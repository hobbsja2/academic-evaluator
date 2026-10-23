(() => {
  // Runs in the Canvas Studio player frame (injected by the popup). It downloads ONLY the
  // audio of the MPEG-DASH stream the player already loaded, using the player's own signed
  // query, and holds it as one fragmented MP4 for the popup. Signed URLs, queries and
  // tokens stay in this frame; the result carries counts, hosts and fixed words only.
  const INIT_NAME = /^init-stream(\d+)\.m4s$/;
  const SEGMENT_NAME = /^chunk-stream(\d+)-(\d+)\.m4s$/;
  const EXCLUDED_MANIFEST_PATHS = [/\/web-app-manifest\//i, /manifest\.json$/i];
  const MANIFEST_PATH = /\.mpd$|manifest/i;
  const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const SCRIPT_REQUEST_TYPES = new Set(['xmlhttprequest', 'fetch']);
  const SEGMENT_CONCURRENCY = 4;
  const SEGMENT_RETRY_ATTEMPTS = 2;
  const SEGMENT_RETRY_DELAY_MS = 500;
  const SEGMENT_TIMEOUT_MS = 30_000;
  const CAPTURE_TIMEOUT_MS = 10 * 60_000;
  const MAX_SEGMENTS = 2000;
  const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
  const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
  const MAX_MANIFEST_PROBES = 4;
  const MAX_MEDIA_INFO_PROBES = 4;
  const MAX_JSON_STRINGS = 500;
  const MAX_REPORTED_CONTENT_TYPES = 6;
  // 0 first: a stream numbered from 0 must not lose its opening segment. A stream numbered
  // from 1 costs one refused request.
  const FALLBACK_START_NUMBERS = [0, 1];
  const END_TOLERANCE_SECONDS = 1.5;
  const DEFAULT_NUMBER_WIDTH = 5;
  const END_STATUSES = new Set(['403', '404']);
  const MEBIBYTE = 1024 * 1024;

  const NOT_PLAYED = "Press play on the student's video for a second, then select Capture and import again.";
  const RETRY_HINT = 'Reload SpeedGrader, press play on the video for a second, and capture again. If it still fails, copy the report below.';

  const state = globalThis.__cgaIntroVideo || (globalThis.__cgaIntroVideo = {});

  /** A planned stop: outcome for the popup, the step that failed and its HTTP status. */
  class CaptureStop extends Error {
    constructor(outcome, stoppedAt, status, message) {
      super(message);
      this.name = 'CaptureStop';
      this.outcome = outcome;
      this.stoppedAt = stoppedAt;
      this.status = status;
    }
  }

  function createReport() {
    return {
      discovery: 'none', attempted: [], manifestFound: false, representationIds: [], initStatuses: {}, handlers: {},
      audioId: null, periods: 0, adaptationSets: 0, contentTypes: [], captionTrack: false, chosen: null, query: 'none',
      segmentHost: null, segmentPathDepth: 0, stoppedAt: 'discovery', failedStatus: null, retries: 0
    };
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const boxes = () => globalThis.cgaMp4Boxes;
  const dash = () => globalThis.cgaDashManifest;

  function isRetryable(status) {
    return status === 'network-error' || status === '408' || status === '429' || Number(status) >= 500;
  }

  /** The body as bytes, or null (and the download stopped) once it would exceed maxBytes. */
  async function readCapped(response, maxBytes) {
    if (!Number.isFinite(maxBytes)) return new Uint8Array(await response.arrayBuffer());
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel();
      return null;
    }
    const parts = [];
    let received = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return new Uint8Array(await new Blob(parts).arrayBuffer());
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        return null;
      }
      parts.push(value);
    }
  }

  /** GET in this frame's context. Retries network errors, 408, 429 and 5xx; never 403/404. */
  async function fetchBytes(url, ctx, attempts = SEGMENT_RETRY_ATTEMPTS, maxBytes = Infinity) {
    for (let attempt = 0; ; attempt += 1) {
      let status = 'network-error';
      try {
        const response = await fetch(url, {
          method: 'GET', mode: 'cors', credentials: 'same-origin', cache: 'no-store',
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(SEGMENT_TIMEOUT_MS)])
        });
        status = String(response.status);
        if (response.ok) {
          const bytes = await readCapped(response, maxBytes);
          return { status: bytes ? status : 'too-large', bytes };
        }
      } catch (error) {
        // A CORS refusal or network failure is a TypeError and a slow request a TimeoutError;
        // both are retried below. Only the overall capture timeout ends the capture.
        if (ctx.signal.aborted) throw error;
      }
      if (attempt >= attempts || !isRetryable(status)) return { status, bytes: null };
      ctx.report.retries += 1;
      await sleep(SEGMENT_RETRY_DELAY_MS * (attempt + 1));
    }
  }

  function addBytes(ctx, bytes) {
    ctx.totalBytes += bytes.byteLength;
    state.progress = { receivedBytes: ctx.totalBytes, totalBytes: 0 };
    if (ctx.totalBytes > ctx.limit) {
      throw new CaptureStop('too-large', 'size', null, `The Studio audio is larger than the ${(ctx.limit / MEBIBYTE).toFixed(1)} MB limit, so nothing was sent.`);
    }
  }

  function parseUrl(raw) {
    try { return new URL(raw, location.href); } catch { return null; }
  }

  function resourceEntries() {
    return performance.getEntriesByType('resource')
      .map((entry) => ({ url: parseUrl(entry.name), initiatorType: entry.initiatorType }))
      .filter((entry) => entry.url && /^https?:$/.test(entry.url.protocol));
  }

  function lastSegment(url) {
    return url.pathname.split('/').pop() || '';
  }

  /** Observed init/chunk requests grouped by directory, keeping one observed signed query. */
  function segmentGroups(entries) {
    const groups = new Map();
    for (const { url } of entries) {
      const chunk = SEGMENT_NAME.exec(lastSegment(url));
      const init = chunk ? null : INIT_NAME.exec(lastSegment(url));
      if (!chunk && !init) continue;
      const dir = new URL('.', url).href;
      const group = groups.get(dir) || { dir, ids: new Set(), query: url.search, fromChunk: false, width: DEFAULT_NUMBER_WIDTH, entries: 0 };
      group.ids.add(Number((chunk || init)[1]));
      group.entries += 1;
      if (chunk && !group.fromChunk) Object.assign(group, { query: url.search, fromChunk: true, width: chunk[2].length });
      groups.set(dir, group);
    }
    return [...groups.values()].sort((left, right) => right.entries - left.entries);
  }

  function recordSegmentShape(report, raw) {
    const url = parseUrl(raw);
    if (!url) return;
    report.segmentHost = url.host;
    report.segmentPathDepth = url.pathname.split('/').filter(Boolean).length;
  }

  /** The audio track's timing, so the end check also works when video and audio share a file. */
  function trackInfo(id, init) {
    return {
      id, init,
      trackId: boxes().trackId(init, 'soun'),
      timescale: boxes().trackTimescale(init, 'soun'),
      durationSeconds: boxes().movieDurationSeconds(init)
    };
  }

  /** 'audio' for an audio-only init, 'muxed' for video plus audio, null without audio. */
  function classifyInit(ctx, id, bytes) {
    const handlers = boxes().handlerTypes(bytes);
    ctx.report.handlers[id] = handlers;
    if (boxes().isEncrypted(bytes)) {
      throw new CaptureStop('encrypted', 'init', null, 'This Studio video is encrypted, so its audio cannot be captured. Download it and use Upload video.');
    }
    if (!handlers.includes('soun')) return null;
    return { ...trackInfo(id, bytes), kind: handlers.every((handler) => handler === 'soun') ? 'audio' : 'muxed' };
  }

  function noInitChoice(ctx, lastStatus) {
    if (lastStatus && !Object.values(ctx.report.initStatuses).includes('200')) {
      return new CaptureStop('init-unreachable', 'init', lastStatus, `Canvas Studio refused the audio download (HTTP ${lastStatus}). ${RETRY_HINT}`);
    }
    return new CaptureStop('no-audio', 'init', null, 'This Studio video has no audio track, so there is nothing to transcribe.');
  }

  /** Fetches each representation's init segment and picks audio by its handler, never by ID. */
  async function chooseByInit(ctx, group) {
    let muxed = null;
    let lastStatus = null;
    for (const id of ctx.report.representationIds) {
      const result = await fetchBytes(`${group.dir}init-stream${id}.m4s${group.query}`, ctx);
      ctx.report.initStatuses[id] = result.status;
      if (!result.bytes) lastStatus = result.status;
      const choice = result.bytes ? classifyInit(ctx, id, result.bytes) : null;
      if (choice?.kind === 'audio') return choice;
      muxed = muxed || choice;
    }
    if (muxed) return muxed;
    throw noInitChoice(ctx, lastStatus);
  }

  function mediaDuration(choice) {
    const fromVideo = [...document.querySelectorAll('video')].map((video) => video.duration)
      .filter((value) => Number.isFinite(value) && value > 0);
    return fromVideo.length ? Math.max(...fromVideo) : choice.durationSeconds;
  }

  /** True when the chunks reach the media's end (within tolerance) or the end cannot be known. */
  function reachedEnd(ctx, choice, chunks) {
    const duration = mediaDuration(choice);
    const last = boxes().firstDecodeTime(chunks[chunks.length - 1], choice.trackId);
    if (!duration || !choice.timescale || last === null) {
      ctx.endUnverified = true;
      return true;
    }
    const previous = chunks.length > 1 ? boxes().firstDecodeTime(chunks[chunks.length - 2], choice.trackId) : null;
    const covered = (last + (previous === null ? 0 : last - previous)) / choice.timescale;
    return covered >= duration - END_TOLERANCE_SECONDS;
  }

  function gap(status) {
    return new CaptureStop('segment-gap', 'segment', status, `Part of the Studio audio could not be downloaded (HTTP ${status}), so nothing was sent. ${RETRY_HINT}`);
  }

  async function retryMissing(ctx, url, status) {
    let lastStatus = status;
    for (let attempt = 1; attempt <= SEGMENT_RETRY_ATTEMPTS; attempt += 1) {
      await sleep(SEGMENT_RETRY_DELAY_MS * attempt);
      ctx.report.retries += 1;
      const result = await fetchBytes(url, ctx, 0);
      if (result.bytes) return result.bytes;
      lastStatus = result.status;
    }
    throw gap(lastStatus);
  }

  async function firstChunk(ctx, chunkUrl) {
    let status = null;
    for (const number of FALLBACK_START_NUMBERS) {
      const result = await fetchBytes(chunkUrl(number), ctx);
      if (result.bytes) return { number, bytes: result.bytes };
      status = result.status;
    }
    throw gap(status);
  }

  function keepChunk(ctx, chunks, bytes) {
    addBytes(ctx, bytes);
    chunks.push(bytes);
    ctx.mediaChunks = chunks.length;
  }

  /** Fetches chunks in windows until the first missing one, which must be the real end. */
  async function fetchPatternChunks(ctx, group, choice) {
    const chunkUrl = (number) => `${group.dir}chunk-stream${choice.id}-${String(number).padStart(group.width, '0')}.m4s${group.query}`;
    const first = await firstChunk(ctx, chunkUrl);
    const chunks = [];
    keepChunk(ctx, chunks, first.bytes);
    for (let next = first.number + 1; chunks.length < MAX_SEGMENTS;) {
      const numbers = Array.from({ length: SEGMENT_CONCURRENCY }, (_, index) => next + index);
      const results = await Promise.all(numbers.map((number) => fetchBytes(chunkUrl(number), ctx)));
      const missing = results.findIndex((result) => !result.bytes);
      for (const result of missing < 0 ? results : results.slice(0, missing)) keepChunk(ctx, chunks, result.bytes);
      if (missing < 0) { next += SEGMENT_CONCURRENCY; continue; }
      const { status } = results[missing];
      if (END_STATUSES.has(status) && reachedEnd(ctx, choice, chunks)) return chunks;
      keepChunk(ctx, chunks, await retryMissing(ctx, chunkUrl(next + missing), status));
      next += missing + 1;
    }
    throw new CaptureStop('too-long', 'segment', null, 'This Studio video has too many parts to capture. Download it and use Upload video.');
  }

  function assemble(ctx, kind, init, chunks, discovery) {
    const type = kind === 'audio' ? 'audio/mp4' : 'video/mp4';
    const held = globalThis.holdCanvasIntroVideoBlob(new Blob(init ? [init, ...chunks] : chunks, { type }), type, 'studio');
    Object.assign(ctx.report, { discovery, stoppedAt: ctx.endUnverified ? 'end-unverified' : 'done' });
    return { ...held, outcome: 'captured', message: null, diagnostics: ctx.report };
  }

  /** PRIMARY path: the init-stream / chunk-stream names the Studio player requested. */
  async function segmentPatternCapture(ctx, group) {
    ctx.report.attempted.push('segment-pattern');
    ctx.report.representationIds = [...group.ids].sort((left, right) => left - right);
    ctx.report.query = group.query ? 'observed-segment' : 'none';
    recordSegmentShape(ctx.report, group.dir);
    ctx.report.stoppedAt = 'init';
    const choice = await chooseByInit(ctx, group);
    ctx.report.audioId = choice.id;
    ctx.report.stoppedAt = 'segment';
    addBytes(ctx, choice.init);
    const chunks = await fetchPatternChunks(ctx, group, choice);
    ctx.report.chosen = { kind: choice.kind, bandwidth: 0, segments: chunks.length };
    return assemble(ctx, choice.kind, choice.init, chunks, 'segment-pattern');
  }

  function isManifestEntry(entry) {
    const path = entry.url.pathname;
    if (EXCLUDED_MANIFEST_PATHS.some((pattern) => pattern.test(path))) return false;
    return /\.mpd$/i.test(path) || (MANIFEST_PATH.test(path) && SCRIPT_REQUEST_TYPES.has(entry.initiatorType));
  }

  async function fetchText(url, ctx) {
    const result = await fetchBytes(url, ctx, 0, MAX_MANIFEST_BYTES);
    return result.bytes ? new TextDecoder().decode(result.bytes) : null;
  }

  async function manifestAt(url, ctx, source) {
    const text = await fetchText(url, ctx);
    return text && text.includes('<MPD') ? { text, url, source } : null;
  }

  /** Strings inside a JSON document (depth-first, bounded). */
  function jsonStrings(value, found = []) {
    if (found.length >= MAX_JSON_STRINGS) return found;
    if (typeof value === 'string') found.push(value);
    else if (value && typeof value === 'object') Object.values(value).forEach((item) => jsonStrings(item, found));
    return found;
  }

  /** Same-origin script requests named like a UUID or *.json: the player's media-info calls. */
  function isMediaInfoEntry(entry) {
    const name = lastSegment(entry.url);
    const named = UUID_SEGMENT.test(name) || /\.json$/i.test(name);
    return named && entry.url.origin === location.origin && SCRIPT_REQUEST_TYPES.has(entry.initiatorType) && !isManifestEntry(entry);
  }

  async function jsonStringsAt(url, ctx) {
    const text = await fetchText(url, ctx);
    try {
      return jsonStrings(JSON.parse(text || 'null'));
    } catch (error) {
      // A body that is not JSON cannot hold a manifest, so this probe is skipped.
      if (error instanceof SyntaxError) return [];
      throw error;
    }
  }

  async function mediaInfoManifest(entries, ctx) {
    const probes = entries.filter(isMediaInfoEntry).reverse().slice(0, MAX_MEDIA_INFO_PROBES);
    for (const entry of probes) {
      const strings = await jsonStringsAt(entry.url.href, ctx);
      // A linked manifest URL carries its own signed query, so it is tried before inline XML.
      const linked = strings.filter((text) => /^https?:\/\//i.test(text)).map(parseUrl)
        .find((url) => url && MANIFEST_PATH.test(url.pathname));
      const found = linked ? await manifestAt(linked.href, ctx, 'media-info') : null;
      if (found) return found;
      const inline = strings.find((text) => text.includes('<MPD'));
      if (inline) return { text: inline, url: entry.url.href, source: 'media-info' };
    }
    return null;
  }

  /** Secondary discovery: Resource Timing, then the player's own state, then media-info JSON. */
  async function discoverManifest(ctx, entries, playerStateUrl) {
    for (const entry of entries.filter(isManifestEntry).reverse().slice(0, MAX_MANIFEST_PROBES)) {
      const found = await manifestAt(entry.url.href, ctx, 'manifest');
      if (found) return found;
    }
    const playerUrl = parseUrl(playerStateUrl || '');
    if (playerUrl && /^https?:$/.test(playerUrl.protocol)) {
      const found = await manifestAt(playerUrl.href, ctx, 'player-state');
      if (found) return found;
    }
    return mediaInfoManifest(entries, ctx);
  }

  function withQuery(raw, query) {
    const url = new URL(raw);
    if (url.search || !query) return url.href;
    url.search = query;
    return url.href;
  }

  /** The first query (observed segment, manifest URL, none) under which the probe segment loads. */
  async function pickQuery(ctx, probeUrl, manifestUrl, groups) {
    if (new URL(probeUrl).search) return { label: 'none', query: '' };
    const dir = new URL('.', probeUrl).href;
    const candidates = [
      { label: 'observed-segment', query: groups.find((group) => group.dir === dir)?.query || '' },
      { label: 'manifest', query: parseUrl(manifestUrl)?.search || '' },
      { label: 'none', query: '' }
    ].filter((candidate, index, list) => list.findIndex((other) => other.query === candidate.query) === index);
    let status = null;
    for (const candidate of candidates) {
      const result = await fetchBytes(withQuery(probeUrl, candidate.query), ctx);
      if (result.bytes) return { ...candidate, bytes: result.bytes };
      status = result.status;
    }
    throw new CaptureStop('init-unreachable', 'init', status, `Canvas Studio refused the audio download (HTTP ${status}). ${RETRY_HINT}`);
  }

  async function fetchAll(ctx, urls) {
    const parts = [];
    for (let start = 0; start < urls.length; start += SEGMENT_CONCURRENCY) {
      const results = await Promise.all(urls.slice(start, start + SEGMENT_CONCURRENCY).map((url) => fetchBytes(url, ctx)));
      const failed = results.find((result) => !result.bytes);
      if (failed) throw gap(failed.status);
      results.forEach((result) => { addBytes(ctx, result.bytes); parts.push(result.bytes); });
    }
    return parts;
  }

  function describeManifest(report, manifest) {
    Object.assign(report, {
      manifestFound: true, periods: manifest.periods, adaptationSets: manifest.adaptationSets.length,
      contentTypes: manifest.contentTypes.slice(0, MAX_REPORTED_CONTENT_TYPES), captionTrack: manifest.captionTrack
    });
  }

  function manifestStop(reason) {
    if (reason === 'too-large') return new CaptureStop('too-large', 'size', null, 'The Studio video has no separate audio track and is larger than the limit, so nothing was sent.');
    if (reason === 'no-audio') return new CaptureStop('no-audio', 'manifest', null, 'This Studio video has no audio track, so there is nothing to transcribe.');
    if (reason === 'encrypted') return new CaptureStop('encrypted', 'manifest', null, 'This Studio video is encrypted, so its audio cannot be captured. Download it and use Upload video.');
    return new CaptureStop('manifest-unsupported', 'manifest', null, 'This Studio video uses a streaming layout the extension cannot read. Copy the report below and share it.');
  }

  /** SECONDARY path: parse the MPD, pick the audio representation and fetch its segments. */
  async function manifestCapture(ctx, entries, playerStateUrl, groups) {
    ctx.report.attempted.push('manifest');
    ctx.report.stoppedAt = 'discovery';
    const found = await discoverManifest(ctx, entries, playerStateUrl);
    if (!found) throw new CaptureStop('studio-not-played', 'discovery', null, NOT_PLAYED);
    ctx.report.stoppedAt = 'manifest';
    const manifest = dash().parseManifest(found.text, found.url);
    if (!manifest.ok) throw manifestStop(manifest.reason);
    describeManifest(ctx.report, manifest);
    const choice = dash().chooseRepresentation(manifest, ctx.limit);
    if (!choice.ok) throw manifestStop(choice.reason);
    const segments = dash().expandSegments(manifest, choice.representation, MAX_SEGMENTS);
    if (!segments.ok) throw manifestStop(segments.reason);
    ctx.report.chosen = { kind: choice.kind, bandwidth: choice.representation.bandwidth, segments: segments.count };
    recordSegmentShape(ctx.report, segments.mediaUrls[0]);
    ctx.report.stoppedAt = 'init';
    const picked = await pickQuery(ctx, segments.initUrl || segments.mediaUrls[0], found.url, groups);
    ctx.report.query = picked.label;
    ctx.report.stoppedAt = 'segment';
    addBytes(ctx, picked.bytes);
    const rest = segments.initUrl ? segments.mediaUrls : segments.mediaUrls.slice(1);
    const parts = await fetchAll(ctx, rest.map((url) => withQuery(url, picked.query)));
    return assemble(ctx, choice.kind, picked.bytes, parts, found.source);
  }

  /** Pattern failures before any media chunk leave room for the manifest path. */
  function allowsManifestFallback(error, ctx) {
    return error instanceof CaptureStop && !ctx.mediaChunks && !['too-large', 'encrypted'].includes(error.outcome);
  }

  async function runCapture(ctx, options) {
    const entries = resourceEntries();
    const groups = segmentGroups(entries);
    let patternError = null;
    if (groups.length) {
      try {
        return await segmentPatternCapture(ctx, groups[0]);
      } catch (error) {
        if (!allowsManifestFallback(error, ctx)) throw error;
        patternError = error;
        ctx.totalBytes = 0;
      }
    }
    try {
      return await manifestCapture(ctx, entries, options.playerStateManifestUrl, groups);
    } catch (error) {
      // The segment-pattern failure (for example the init status) explains more than "not found".
      if (patternError && error instanceof CaptureStop && error.outcome === 'studio-not-played') throw patternError;
      throw error;
    }
  }

  function failureResult(ctx, error) {
    if (error instanceof CaptureStop) {
      Object.assign(ctx.report, { stoppedAt: error.stoppedAt, failedStatus: error.status });
      return { ok: false, outcome: error.outcome, message: error.message, diagnostics: ctx.report };
    }
    if (ctx.signal.aborted) {
      return { ok: false, outcome: 'timeout', message: 'Downloading the Studio audio took longer than 10 minutes. Download the video and use Upload video.', diagnostics: ctx.report };
    }
    return { ok: false, outcome: 'error', message: `Capturing the Studio audio failed (${error instanceof Error ? error.name : 'unknown error'}). Copy the report below.`, diagnostics: ctx.report };
  }

  globalThis.captureStudioDashAudio = async (options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CAPTURE_TIMEOUT_MS);
    const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_AUDIO_BYTES;
    const ctx = { signal: controller.signal, limit: Math.min(maxBytes, MAX_AUDIO_BYTES), totalBytes: 0, mediaChunks: 0, endUnverified: false, report: createReport() };
    state.progress = { receivedBytes: 0, totalBytes: 0 };
    try {
      if (!boxes() || !dash() || typeof globalThis.holdCanvasIntroVideoBlob !== 'function') throw new Error('helpers-missing');
      return await runCapture(ctx, options);
    } catch (error) {
      return failureResult(ctx, error);
    } finally {
      clearTimeout(timer);
    }
  };
})();
