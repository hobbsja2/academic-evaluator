(() => {
  // "Introduction video only" capture: find the student's video in SpeedGrader,
  // download it inside the page, pull it into the popup in slices, and send it to
  // the local app, which transcribes it on this computer.
  const LOCAL_API = 'http://127.0.0.1:8787/api/discussions/intro-video';
  const PAGE_SCRIPTS = ['canvas-rubric-parser.js', 'canvas-media-capture.js', 'canvas-media-transfer.js'];
  const CHUNK_BYTES = 8 * 1024 * 1024;
  const MAX_CANDIDATES = 5;
  const PROGRESS_INTERVAL_MS = 1000;
  const TOP_FRAME_ID = 0;
  // Canvas-path failures after which the Canvas Studio (DASH) capture is tried.
  const STUDIO_FALLBACK_OUTCOMES = ['studio', 'unresolved', 'streaming', 'download-blocked', 'http-error'];
  const MAX_REPORT_ITEMS = 10;
  // Shown when the Studio audio stopped at a refused segment and the media length was unknown.
  const END_UNVERIFIED_WARNING = 'The end of the audio could not be confirmed; check that the transcript is complete.';
  const MIME_EXTENSIONS = {
    'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/x-matroska': '.mkv',
    'video/x-m4v': '.m4v', 'video/3gpp': '.3gp', 'video/mpeg': '.mpeg', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a',
    'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/aac': '.aac', 'audio/ogg': '.ogg',
    'audio/webm': '.webm'
  };

  function count(value) {
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  }

  function yesNo(value) {
    return value === true ? 'yes' : 'no';
  }

  function safeLines(list) {
    // Defence in depth: the page side already strips queries; drop anything that still looks like one.
    return Array.isArray(list)
      ? list.filter((line) => typeof line === 'string' && !/[?=#@]/.test(line)).slice(0, 25).map((line) => `  ${line.slice(0, 160)}`)
      : [];
  }

  // Report values are reduced to fixed word characters, hosts and numbers.
  function word(value) {
    return typeof value === 'string' || typeof value === 'number' ? String(value).replace(/[^a-z0-9-]/gi, '').slice(0, 30) || 'none' : 'none';
  }

  function host(value) {
    return typeof value === 'string' && /^(\(canvas\)|[a-z0-9.-]{1,80}(:\d{1,5})?)$/i.test(value) ? value : 'unknown';
  }

  function words(list) {
    return Array.isArray(list) && list.length ? list.slice(0, MAX_REPORT_ITEMS).map(word).join(', ') : 'none';
  }

  function hosts(list) {
    return Array.isArray(list) && list.length ? list.slice(0, MAX_REPORT_ITEMS).map(host).join(', ') : 'none';
  }

  function pairs(object, format = word) {
    const entries = object && typeof object === 'object' ? Object.entries(object).slice(0, MAX_REPORT_ITEMS) : [];
    return entries.length ? entries.map(([key, value]) => `${format(key)} ${Array.isArray(value) ? words(value) : word(value)}`).join(' · ') : 'none';
  }

  /** Canvas Studio lines: counts, hosts and fixed words only (never a path or query). */
  function studioLines(studio) {
    if (!studio || typeof studio !== 'object') return [];
    const chosen = studio.chosen || {};
    return ['Canvas Studio:', ...safeLines([
      `Frames by host: ${pairs(studio.framesByHost, host)} · cross-origin child frame hosts ${hosts(studio.inaccessibleFrameHosts)}`,
      `Frames the extension could not enter: ${hosts(studio.unreachedFrameHosts)}`,
      `Permission: ${word(studio.permission)} · player libraries ${words(studio.playerLibraries)}`,
      `Discovery: ${word(studio.discovery)} · tried ${words(studio.attempted)} · manifest found ${yesNo(studio.manifestFound)}`,
      `Representations: ${words(studio.representationIds)} · init status ${pairs(studio.initStatuses)} · tracks ${pairs(studio.handlers)} · audio ${word(studio.audioId)}`,
      `Manifest: periods ${count(studio.periods)} · adaptation sets ${count(studio.adaptationSets)} · types ${words(studio.contentTypes)} · captions ${yesNo(studio.captionTrack)}`,
      `Chosen: ${word(chosen.kind)} · bandwidth ${count(chosen.bandwidth)} · segments ${count(chosen.segments)} · query ${word(studio.query)}`,
      `Segments: host ${studio.segmentHost ? host(studio.segmentHost) : 'none'} · path depth ${count(studio.segmentPathDepth)}`,
      `Result: stopped at ${word(studio.stoppedAt)} · failed status ${word(studio.failedStatus)} · retries ${count(studio.retries)}`
    ])];
  }

  /** Builds the copyable report only from counts and already-sanitized patterns. */
  function formatReport(report) {
    if (!report || typeof report !== 'object') return 'No diagnostics were returned by the page.';
    const dom = report.dom || {};
    const refs = report.references || {};
    const discussion = report.discussion || {};
    const version = chrome.runtime.getManifest().version;
    const patterns = safeLines(report.urlPatterns);
    const attempts = safeLines(report.attempts);
    return [
      `Canvas intro video capture report v${count(report.version)} (extension ${version})`,
      `Page: ${safeLines([report.page])[0]?.trim() || 'unknown'}`,
      `Student selected: ${yesNo(report.studentSelected)} · anonymous grading: ${yesNo(report.anonymous)}`,
      `Discussion API: topic found ${yesNo(discussion.topicFound)} · student entries ${count(discussion.studentEntries)} · entries scanned ${count(discussion.entriesScanned)}`,
      `Page elements: documents ${count(dom.documentsScanned)} · cross-origin frames ${count(dom.crossOriginFrames)} · video ${count(dom.video)} · audio ${count(dom.audio)} · source ${count(dom.source)} · iframe ${count(dom.iframe)} · media comments ${count(dom.mediaComment)} · file links ${count(dom.fileLink)}`,
      `References: media object ${count(refs.mediaObject)} · media attachment ${count(refs.mediaAttachment)} · file ${count(refs.file)} · direct ${count(refs.direct)} · streaming ${count(refs.streaming)} · Studio ${count(refs.studio)} · YouTube ${count(refs.youtube)} · other host ${count(refs.external)}`,
      'URL patterns:', ...(patterns.length ? patterns : ['  none']),
      'Requests:', ...(attempts.length ? attempts : ['  none']),
      ...studioLines(report.studio),
      `Outcome: ${typeof report.outcome === 'string' ? report.outcome.replace(/[^a-z-]/g, '') : 'unknown'}`
    ].join('\n');
  }

  function megabytes(bytes) {
    return (count(bytes) / 1048576).toFixed(1);
  }

  async function inPage(tabId, func, args = [], frameId = TOP_FRAME_ID) {
    const target = frameId === TOP_FRAME_ID ? { tabId } : { tabId, frameIds: [frameId] };
    const [injection] = await chrome.scripting.executeScript({ target, func, args });
    return injection?.result;
  }

  function skippedProgressRead() {
    // A missed progress read only skips one status update; the next tick retries.
  }

  function releaseFailed() {
    // The tab may have navigated or closed; the page side also releases itself after RELEASE_AFTER_MS.
  }

  // A non-JSON body is reported by its HTTP status by the caller.
  const noJsonBody = () => null;

  async function readStatus() {
    let response;
    try {
      response = await fetch(`${LOCAL_API}/status`, { cache: 'no-store' });
    } catch {
      throw new Error('Open the local application first.');
    }
    const status = await response.json().catch(noJsonBody);
    if (!response.ok || !status) throw new Error(`The local app could not report its video setup (${response.status}).`);
    if (!status.ready) {
      const reason = status.ffmpeg?.reason || status.transcriber?.reason ||
        (status.ollama?.modelAvailable ? null : 'the local Ollama model is unavailable.');
      throw new Error(`The local app is not set up for video yet: ${reason || 'see the Discussions tab.'}`);
    }
    return status;
  }

  async function downloadFirstAvailable(tabId, found, maxBytes, setStatus) {
    let last = null;
    const total = Math.min(found.candidates.length, MAX_CANDIDATES);
    for (let index = 0; index < total; index += 1) {
      const timer = setInterval(() => {
        void inPage(tabId, () => globalThis.canvasIntroVideoProgress()).then((progress) => {
          if (progress) setStatus(`Downloading from Canvas… ${megabytes(progress.receivedBytes)} / ${progress.totalBytes ? megabytes(progress.totalBytes) : '?'} MB`);
        }, skippedProgressRead);
      }, PROGRESS_INTERVAL_MS);
      try {
        last = await inPage(tabId, (options) => globalThis.downloadCanvasIntroVideo(options), [{ candidateIndex: index, maxBytes }]);
      } finally {
        clearInterval(timer);
      }
      if (last?.ok || last?.outcome === 'too-large') return last;
    }
    return last;
  }

  function decodeBase64(data) {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(data);
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  async function pullBlob(tabId, frameId, downloaded, setStatus) {
    const parts = [];
    let received = 0;
    for (let index = 0; ; index += 1) {
      const chunk = await inPage(tabId, (chunkIndex, size) => globalThis.readCanvasIntroVideoChunk(chunkIndex, size), [index, CHUNK_BYTES], frameId);
      if (!chunk || typeof chunk.data !== 'string') throw new Error('The video could not be read from the page. Capture again.');
      const bytes = decodeBase64(chunk.data);
      parts.push(bytes);
      received += bytes.byteLength;
      setStatus(`Sending to the local app… ${megabytes(received)} / ${megabytes(downloaded.bytes)} MB`);
      if (chunk.done) break;
    }
    return new Blob(parts, { type: downloaded.contentType });
  }

  async function sendToLocalApp(blob, downloaded, courseToken) {
    const body = new FormData();
    body.append('sourceKind', downloaded.sourceKind);
    body.append('video', blob, `speedgrader-capture${MIME_EXTENSIONS[downloaded.contentType] || '.mp4'}`);
    let response;
    try {
      response = await fetch(`${LOCAL_API}/capture?selectedCourseToken=${encodeURIComponent(courseToken)}`, { method: 'POST', body });
    } catch {
      throw new Error('The local application could not be reached while sending the video.');
    }
    const payload = await response.json().catch(noJsonBody);
    if (!response.ok || payload?.staged !== true) {
      throw new Error(typeof payload?.error === 'string' && payload.error ? payload.error : `Sending the video failed (${response.status}).`);
    }
    return payload;
  }

  /** The existing Canvas path: a resolved Canvas media source downloaded in the top frame. */
  async function canvasAttempt(tabId, found, maxBytes, setStatus) {
    if (!found?.ok) return { ok: false, outcome: found?.outcome || 'error', message: found?.message || 'No video was found on this page.' };
    const downloaded = await downloadFirstAvailable(tabId, found, maxBytes, setStatus);
    if (downloaded?.ok) return { ok: true, downloaded, frameId: TOP_FRAME_ID };
    found.diagnostics.outcome = downloaded?.outcome || 'download-failed';
    return { ok: false, outcome: found.diagnostics.outcome, message: downloaded?.message || 'The video could not be downloaded.' };
  }

  /** Canvas Studio fallback. Without any Studio player evidence the original failure stands. */
  async function studioAttempt(session, found, maxBytes, original) {
    session.setStatus('Looking for a Canvas Studio player…');
    const studio = await globalThis.introVideoStudio.capture({
      tabId: session.tabId, maxBytes, studioHosts: Array.isArray(found?.studioHosts) ? found.studioHosts : [], setStatus: session.setStatus
    });
    if (studio.frameId !== null) session.studioFrameId = studio.frameId;
    if (found?.diagnostics) {
      found.diagnostics.studio = studio.studioReport;
      if (studio.outcome !== 'no-player-evidence') found.diagnostics.outcome = studio.outcome;
    }
    return studio.outcome === 'no-player-evidence' ? original : studio;
  }

  function sentLabel(downloaded) {
    if (downloaded.sourceKind !== 'studio') return 'Video';
    return String(downloaded.contentType).startsWith('audio/') ? 'Studio audio' : 'Studio video';
  }

  /** The success text; a Studio capture whose end could not be confirmed says so. */
  function sentMessage(attempt, what, course) {
    const message = `${what} sent to ${course}. In the local app open Discussions → Introduction video and select Check for captured video. Keep this popup open until you see this message next time.`;
    return attempt.studioReport?.stoppedAt === 'end-unverified' ? `${message} ${END_UNVERIFIED_WARNING}` : message;
  }

  async function capture(session) {
    const { tabId, courseToken, setStatus } = session;
    const status = await readStatus();
    setStatus('Looking for the introduction video…');
    await chrome.scripting.executeScript({ target: { tabId }, files: PAGE_SCRIPTS });
    const found = await inPage(tabId, () => globalThis.findCanvasIntroVideo());
    let attempt = await canvasAttempt(tabId, found, status.maxBytes, setStatus);
    if (!attempt.ok && STUDIO_FALLBACK_OUTCOMES.includes(attempt.outcome)) attempt = await studioAttempt(session, found, status.maxBytes, attempt);
    if (!attempt.ok) {
      return { ok: false, outcome: attempt.outcome, origins: attempt.origins || [], message: attempt.message, report: formatReport(found?.diagnostics) };
    }
    const { downloaded } = attempt;
    const blob = await pullBlob(tabId, attempt.frameId, downloaded, setStatus);
    setStatus('Checking the video in the local app…');
    const payload = await sendToLocalApp(blob, downloaded, courseToken);
    const course = payload.course ? `${payload.course.code} · Section ${payload.course.section}` : 'the selected course';
    return { ok: true, outcome: 'sent', message: sentMessage(attempt, sentLabel(downloaded), course), report: null };
  }

  async function run(options) {
    const session = { ...options, studioFrameId: null };
    try {
      return await capture(session);
    } finally {
      await inPage(options.tabId, () => globalThis.releaseCanvasIntroVideo?.()).catch(releaseFailed);
      if (session.studioFrameId !== null) {
        await inPage(options.tabId, () => globalThis.releaseCanvasIntroVideo?.(), [], session.studioFrameId).catch(releaseFailed);
      }
    }
  }

  globalThis.introVideoPopup = Object.freeze({ run, formatReport });
})();
