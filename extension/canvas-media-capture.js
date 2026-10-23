(() => {
  // Finds the selected student's introduction video in SpeedGrader and resolves it
  // to downloadable sources. Real URLs stay in this isolated world; the popup only
  // receives kinds, content types, and a privacy-safe diagnostics report.
  const MAX_LIST_ITEMS = 25;
  const MAX_FRAME_DEPTH = 3;
  const MAX_CANDIDATES = 5;
  const MAX_FILE_LOOKUPS = 6;
  const MAX_STUDIO_HOSTS = 5;
  // Canvas Studio (Instructure Media) players and LTI launches live on these hosts.
  const STUDIO_HOST_SUFFIXES = ['instructuremedia.com'];
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  // Only these structural words survive in a reported path; everything else is masked,
  // so a file name or a student name can never appear in the report.
  const SAFE_SEGMENTS = new Set([
    'api', 'v1', 'courses', 'assignments', 'gradebook', 'speed_grader', 'submissions', 'discussion_topics',
    'entries', 'view', 'media_objects', 'media_objects_iframe', 'media_attachments', 'media_attachments_iframe',
    'media_comments', 'media_download', 'files', 'file_contents', 'download', 'preview', 'inline', 'info',
    'sources', 'external_tools', 'retrieve', 'sessionless_launch', 'users', 'groups', 'embed', 'watch',
    'shorts', 'media', 'medias', 'lti', 'launch', 'player', 'iframe', 'video', 'videos', 'audio', 'p', 'sp',
    'entryid', 'flavorid', 'playmanifest', 'format', 'url', 'protocol', 'raw', 'redirect', 'cdn', 'fixture-media'
  ]);

  const state = globalThis.__cgaIntroVideo || (globalThis.__cgaIntroVideo = {});

  function createReport() {
    return {
      version: 1,
      page: 'unknown',
      studentSelected: false,
      anonymous: false,
      discussion: { topicFound: false, studentEntries: 0, entriesScanned: 0 },
      dom: { documentsScanned: 0, crossOriginFrames: 0, video: 0, audio: 0, source: 0, iframe: 0, mediaComment: 0, fileLink: 0 },
      references: { mediaObject: 0, mediaAttachment: 0, file: 0, direct: 0, streaming: 0, studio: 0, youtube: 0, external: 0 },
      urlPatterns: [],
      attempts: [],
      outcome: 'pending'
    };
  }

  function pushLimited(list, value) {
    if (list.length < MAX_LIST_ITEMS && !list.includes(value)) list.push(value);
  }

  function sanitizeSegment(segment) {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { decoded = segment; }
    if (/^\d+$/.test(decoded) || /^m-/i.test(decoded) || /^\d_/.test(decoded) || UUID.test(decoded)) return ':id';
    if (decoded.includes('.')) return ':file';
    if (decoded.length > 24) return ':id';
    return SAFE_SEGMENTS.has(decoded.toLowerCase()) ? decoded : ':seg';
  }

  /** Host plus masked path. Never a query string, fragment, credentials, or file name. */
  function sanitizePattern(raw, kind) {
    let url;
    try { url = new URL(raw, location.href); } catch { return `${kind} unreadable-url`; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return `${kind} ${url.protocol}`;
    const host = url.host === location.host ? '(canvas)' : url.host;
    // Eight segments keeps the endpoint name of the deepest Canvas API path (.../discussion_topics/:id/view).
    const segments = url.pathname.split('/').filter(Boolean).slice(0, 8).map(sanitizeSegment);
    return `${kind} ${host}/${segments.join('/')}`;
  }

  function hostOf(raw) {
    try {
      const url = new URL(raw, location.href);
      return url.host === location.host ? 'Canvas' : url.host;
    } catch {
      return 'an unknown host';
    }
  }

  function absoluteUrl(raw) {
    try { return new URL(raw, location.href).href; } catch { return null; }
  }

  function isHost(host, suffix) {
    return host === suffix || host.endsWith(`.${suffix}`);
  }

  /** { kind, host } for Studio or YouTube, including a Studio LTI launch wrapped by Canvas. */
  function hostedTarget(urlValue) {
    let url;
    try { url = new URL(urlValue, location.href); } catch { return null; }
    if (STUDIO_HOST_SUFFIXES.some((suffix) => isHost(url.hostname, suffix))) return { kind: 'studio', host: url.host };
    if (['youtube.com', 'youtube-nocookie.com', 'youtu.be'].some((host) => isHost(url.hostname, host))) return { kind: 'youtube', host: url.host };
    if (/\/external_tools\/retrieve/.test(url.pathname)) {
      const inner = url.searchParams.get('url');
      const target = inner ? hostedTarget(inner) : null;
      if (target?.kind === 'studio') return target;
    }
    return null;
  }

  function hostedReference(target) {
    return target.kind === 'studio' ? { kind: 'studio', host: target.host, key: target.host } : { kind: target.kind, key: target.kind };
  }

  function frameReference(src) {
    const absolute = absoluteUrl(src);
    if (!absolute) return null;
    const hosted = hostedTarget(absolute);
    if (hosted) return hostedReference(hosted);
    const attachment = /\/media_attachments_iframe\/(\d+)/.exec(absolute);
    if (attachment) return { kind: 'media-attachment', id: attachment[1] };
    const object = /\/media_objects_iframe\/([^/?#]+)/.exec(absolute);
    if (object) return { kind: 'media-object', id: decodeURIComponent(object[1]) };
    const url = new URL(absolute);
    if (url.host !== location.host) return { kind: 'external', host: url.host, key: url.host };
    return null;
  }

  function linkReference(element) {
    const href = element.getAttribute('href') || '';
    const idMatch = /^media_comment_(.+)$/.exec(element.id || '');
    if (idMatch) return { kind: 'media-object', id: idMatch[1] };
    const object = /\/media_objects\/([^/?#]+)/.exec(href);
    if (object) return { kind: 'media-object', id: decodeURIComponent(object[1]) };
    const absolute = absoluteUrl(href);
    const hosted = absolute ? hostedTarget(absolute) : null;
    if (hosted) return hostedReference(hosted);
    const file = /\/files\/(\d+)/.exec(href);
    if (file && absolute && new URL(absolute).host === location.host) return { kind: 'file', id: file[1] };
    return null;
  }

  function mediaElementReference(element) {
    const src = element.getAttribute('src') || '';
    if (/^blob:/i.test(src)) {
      const holder = element.closest('[data-media-id],[data-media_comment_id]');
      const id = holder?.getAttribute('data-media-id') || holder?.getAttribute('data-media_comment_id');
      return id ? { kind: 'media-object', id, streaming: true } : { kind: 'streaming', key: 'streaming' };
    }
    const absolute = absoluteUrl(src);
    return absolute ? { kind: 'direct', url: absolute } : null;
  }

  function countElements(root, report) {
    report.dom.video += root.querySelectorAll('video').length;
    report.dom.audio += root.querySelectorAll('audio').length;
    report.dom.source += root.querySelectorAll('video source, audio source').length;
    report.dom.iframe += root.querySelectorAll('iframe').length;
    report.dom.mediaComment += root.querySelectorAll('[data-media-id],[data-media_comment_id],a.instructure_inline_media_comment').length;
    report.dom.fileLink += root.querySelectorAll('a[href*="/files/"]').length;
  }

  /** Collects video references from a parsed entry or a submission document. */
  function referencesIn(root, report) {
    const found = [];
    const add = (ref, pattern, kind) => {
      if (pattern) pushLimited(report.urlPatterns, sanitizePattern(pattern, kind));
      if (ref) found.push(ref);
    };
    root.querySelectorAll('video[src], audio[src], video source[src], audio source[src]').forEach((element) => {
      add(mediaElementReference(element), element.getAttribute('src'), element.tagName.toLowerCase());
    });
    root.querySelectorAll('iframe[src]').forEach((element) => add(frameReference(element.getAttribute('src')), element.getAttribute('src'), 'iframe'));
    root.querySelectorAll('[data-media-id],[data-media_comment_id]').forEach((element) => {
      if (element.matches('video, audio') || element.querySelector('video[src^="blob:"]')) return;
      const id = element.getAttribute('data-media-id') || element.getAttribute('data-media_comment_id');
      if (id) add({ kind: 'media-object', id }, null, 'media');
    });
    root.querySelectorAll('a.instructure_inline_media_comment, a[href*="/media_objects/"], a[href*="/files/"], a[href*="instructuremedia.com"], a[href*="youtu"]').forEach((element) => {
      add(linkReference(element), element.getAttribute('href'), 'link');
    });
    return found;
  }

  function referenceKey(ref) {
    return `${ref.kind}:${ref.id || ref.url || ref.key || ''}`;
  }

  function dedupe(refs, report) {
    const seen = new Map();
    for (const ref of refs) {
      const key = referenceKey(ref);
      if (!seen.has(key)) seen.set(key, ref);
    }
    const unique = [...seen.values()];
    const counterName = { 'media-object': 'mediaObject', 'media-attachment': 'mediaAttachment' };
    for (const ref of unique) {
      const name = counterName[ref.kind] || ref.kind;
      if (name in report.references) report.references[name] += 1;
      if (ref.streaming) report.references.streaming += 1;
    }
    return unique;
  }

  const RESOLVED_FRAME_KINDS = new Set(['media-object', 'media-attachment']);

  /**
   * Counts elements in every reachable document and collects references below the top one.
   * A media iframe that already resolves to a media id is collected as one reference, so the
   * player inside it is counted but not collected again (collect=false).
   */
  function readableChild(frame) {
    let child = null;
    try { child = frame.contentDocument; } catch { child = null; }
    return child && child.documentElement ? child : null;
  }

  /** Below the top document, a media iframe already collected as a reference hides its contents. */
  function childCollects(frame, isTop, collect) {
    if (isTop || !collect) return collect;
    return !RESOLVED_FRAME_KINDS.has(frameReference(frame.getAttribute('src') || '')?.kind);
  }

  function scanDocument(doc, depth, isTop, report, collected, collect = true) {
    report.dom.documentsScanned += 1;
    countElements(doc, report);
    if (isTop) doc.querySelectorAll('iframe[src]').forEach((frame) => pushLimited(report.urlPatterns, sanitizePattern(frame.getAttribute('src'), 'iframe(top)')));
    else if (collect) collected.push(...referencesIn(doc, report));
    if (depth >= MAX_FRAME_DEPTH) return;
    for (const frame of doc.querySelectorAll('iframe')) {
      const child = readableChild(frame);
      if (child) scanDocument(child, depth + 1, false, report, collected, childCollects(frame, isTop, collect));
      else report.dom.crossOriginFrames += 1;
    }
  }

  function helpers() {
    return globalThis.canvasCaptureHelpers;
  }

  async function fetchJson(path, report) {
    const url = new URL(path, location.origin);
    let status = 'network-error';
    try {
      const response = await fetch(url, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin', headers: { Accept: 'application/json' }
      });
      status = String(response.status);
      if (!response.ok) return null;
      const text = await response.text();
      // Canvas may prefix JSON with while(1); to block JSON hijacking.
      return JSON.parse(text.replace(/^while\(1\);/, ''));
    } catch {
      if (status !== 'network-error') status = `${status} unreadable`;
      return null;
    } finally {
      pushLimited(report.attempts, `GET ${sanitizePattern(url.href, '').trim()} -> ${status}`);
    }
  }

  function isMediaType(value) {
    return /^(video|audio)\//.test(value);
  }

  function mediaSources(body) {
    const object = helpers().jsonObject(body);
    const list = Array.isArray(object?.media_sources) ? object.media_sources : Array.isArray(object?.sources) ? object.sources : [];
    return list.map((value) => helpers().jsonObject(value)).filter(Boolean).map((source) => ({
      url: typeof source.url === 'string' ? absoluteUrl(source.url) : null,
      contentType: String(source.content_type || source.contentType || '').toLowerCase().split(';')[0],
      size: Number(source.size) || Number.MAX_SAFE_INTEGER,
      bitrate: Number(source.bitrate) || Number.MAX_SAFE_INTEGER
    })).filter((source) => source.url && isMediaType(source.contentType));
  }

  async function resolveMediaObject(id, ctx) {
    const encoded = encodeURIComponent(id);
    for (const path of [`/media_objects/${encoded}/info`, `/api/v1/media_objects/${encoded}?include[]=sources`]) {
      const sources = mediaSources(await fetchJson(path, ctx.report));
      if (sources.length) return sources;
    }
    const list = await fetchJson(`/api/v1/courses/${encodeURIComponent(ctx.courseId)}/media_objects` +
      '?per_page=100&sort=created_at&order=desc&exclude[]=tracks', ctx.report);
    const match = Array.isArray(list) ? list.find((item) => String(helpers().jsonObject(item)?.media_id) === id) : null;
    return mediaSources(match);
  }

  async function resolveFile(id, ctx, fallback) {
    if (ctx.fileLookups >= MAX_FILE_LOOKUPS) return [];
    ctx.fileLookups += 1;
    const file = helpers().jsonObject(await fetchJson(`/api/v1/files/${encodeURIComponent(id)}`, ctx.report));
    const contentType = String(file?.['content-type'] || file?.content_type || fallback?.contentType || '').toLowerCase();
    if (!isMediaType(contentType)) return [];
    if (typeof file?.media_entry_id === 'string' && file.media_entry_id) {
      const flavors = await resolveMediaObject(file.media_entry_id, ctx);
      if (flavors.length) return flavors;
    }
    const url = typeof file?.url === 'string' ? absoluteUrl(file.url) : fallback?.url || null;
    return url ? [{ url, contentType, size: Number(file?.size) || Number.MAX_SAFE_INTEGER, bitrate: Number.MAX_SAFE_INTEGER }] : [];
  }

  async function resolveMediaAttachment(id, ctx) {
    const encoded = encodeURIComponent(id);
    for (const path of [`/media_attachments/${encoded}/info`, `/api/v1/media_attachments/${encoded}`]) {
      const sources = mediaSources(await fetchJson(path, ctx.report));
      if (sources.length) return sources;
    }
    return resolveFile(id, ctx, null);
  }

  async function resolveReference(ref, ctx) {
    if (ref.kind === 'media-object') return resolveMediaObject(ref.id, ctx);
    if (ref.kind === 'media-attachment') return resolveMediaAttachment(ref.id, ctx);
    if (ref.kind === 'file') return resolveFile(ref.id, ctx, ref.fallbackUrl ? { url: ref.fallbackUrl, contentType: ref.contentType } : null);
    return [{ url: ref.url, contentType: '', size: Number.MAX_SAFE_INTEGER, bitrate: Number.MAX_SAFE_INTEGER }];
  }

  /** Audio-only first, then the smallest file, then the lowest bitrate. */
  function bySmallestWithAudio(left, right) {
    const audio = Number(right.contentType.startsWith('audio/')) - Number(left.contentType.startsWith('audio/'));
    return audio || left.size - right.size || left.bitrate - right.bitrate;
  }

  function flattenRaw(entries, collected, parentId) {
    if (!Array.isArray(entries)) return;
    for (const value of entries) {
      const entry = helpers().jsonObject(value);
      if (!entry || collected.length >= 5000) continue;
      const attachments = [entry.attachment, ...(Array.isArray(entry.attachments) ? entry.attachments : [])];
      if (!entry.deleted) {
        collected.push({
          userId: helpers().jsonId(entry.user_id, null),
          parentId,
          message: typeof entry.message === 'string' ? entry.message : '',
          attachments: attachments.map((item) => helpers().jsonObject(item)).filter(Boolean)
        });
      }
      flattenRaw(entry.replies, collected, helpers().jsonId(entry.id, null));
    }
  }

  function entryReferences(entry, report) {
    const refs = referencesIn(new DOMParser().parseFromString(entry.message, 'text/html'), report);
    for (const attachment of entry.attachments) {
      const type = String(attachment['content-type'] || attachment.content_type || '').toLowerCase();
      const id = helpers().jsonId(attachment.id, null);
      if (!id || !isMediaType(type)) continue;
      refs.push({ kind: 'file', id, contentType: type, fallbackUrl: typeof attachment.url === 'string' ? absoluteUrl(attachment.url) : null });
    }
    return refs;
  }

  /** The student's own entries from the Canvas API, or null when they cannot be identified. */
  async function apiReferences(details, studentId, ctx) {
    const topic = await helpers().fetchDiscussionTopicId(details);
    pushLimited(ctx.report.attempts, `GET (canvas)/api/v1/courses/:id/assignments/:id -> ${topic.topicId ? 'discussion topic found' : 'no discussion topic'}`);
    if (!topic.topicId) return null;
    ctx.report.discussion.topicFound = true;
    const view = helpers().jsonObject(await fetchJson(`/api/v1/courses/${encodeURIComponent(details.courseId)}` +
      `/discussion_topics/${encodeURIComponent(topic.topicId)}/view`, ctx.report));
    if (!view) return null;
    const entries = [];
    flattenRaw(view.view, entries, null);
    flattenRaw(view.new_entries, entries, null);
    ctx.report.discussion.entriesScanned = entries.length;
    const own = entries.filter((entry) => entry.userId === String(studentId))
      .sort((left, right) => Number(Boolean(left.parentId)) - Number(Boolean(right.parentId)));
    ctx.report.discussion.studentEntries = own.length;
    if (!own.length) return null;
    return dedupe(own.flatMap((entry) => entryReferences(entry, ctx.report)), ctx.report);
  }

  const CAPTURABLE = new Set(['media-object', 'media-attachment', 'file', 'direct']);
  const NONE_MESSAGE = "No video was found in this student's discussion entries. Copy the report below if you expected one.";

  function hostedMessage(ref) {
    if (ref.kind === 'studio') return 'This video is in Canvas Studio. Press play on it for a second, then select Capture and import again. If that does not work, copy the report below.';
    if (ref.kind === 'youtube') return 'This video is hosted on YouTube and cannot be captured. Download it and use Upload video in the local app.';
    return `This video is hosted on ${ref.host} and cannot be captured. Download it and use Upload video.`;
  }

  /** Hosts (never paths) of Canvas Studio references, so the popup can ask for Studio access. */
  function studioHostsOf(refs) {
    return [...new Set((refs || []).filter((ref) => ref.kind === 'studio' && ref.host).map((ref) => ref.host))].slice(0, MAX_STUDIO_HOSTS);
  }

  function failure(report, outcome, message, refs = []) {
    report.outcome = outcome;
    state.candidates = [];
    return { ok: false, outcome, message, candidates: [], studioHosts: studioHostsOf(refs), diagnostics: report };
  }

  async function resolveCandidates(refs, ctx) {
    const candidates = [];
    for (const ref of refs.filter((item) => CAPTURABLE.has(item.kind))) {
      if (candidates.length >= MAX_CANDIDATES) break;
      const sources = (await resolveReference(ref, ctx)).sort(bySmallestWithAudio);
      for (const source of sources) {
        const sameOrigin = new URL(source.url).origin === location.origin;
        candidates.push({ ...source, kind: ref.kind, sameOrigin, host: hostOf(source.url) });
      }
    }
    return candidates.slice(0, MAX_CANDIDATES);
  }

  function noCandidateFailure(refs, report, resolvedNothing) {
    const hosted = refs.find((ref) => ref.kind === 'studio' || ref.kind === 'youtube' || ref.kind === 'external');
    if (hosted) return failure(report, hosted.kind, hostedMessage(hosted), refs);
    if (resolvedNothing) {
      return failure(report, 'unresolved', 'A video was found, but Canvas did not return a downloadable file for it. Download it from SpeedGrader and use Upload video. Copy the report below if you expected one.', refs);
    }
    if (refs.some((ref) => ref.kind === 'streaming')) {
      return failure(report, 'streaming', 'This video only streams in the page and has no downloadable source. Download it from SpeedGrader and use Upload video.', refs);
    }
    return failure(report, 'none', NONE_MESSAGE, refs);
  }

  async function findIntroVideo() {
    const report = createReport();
    if (!helpers()) return failure(report, 'error', 'The capture helpers did not load. Reload the extension and try again.');
    const details = helpers().safeUrlDetails(location.href);
    report.page = sanitizePattern(location.href, 'page').replace(/^page /, '');
    const studentId = helpers().speedGraderStudentId();
    report.studentSelected = Boolean(studentId);
    report.anonymous = helpers().speedGraderIsAnonymous();
    if (!studentId || !details.courseId || !details.assignmentId) return failure(report, 'no-student', helpers().missingStudentError());
    const ctx = { report, courseId: details.courseId, fileLookups: 0 };
    const domCollected = [];
    scanDocument(document, 0, true, report, domCollected);
    let refs = await apiReferences(details, studentId, ctx);
    if (!refs) {
      refs = dedupe(domCollected, report);
      const capturable = refs.filter((ref) => CAPTURABLE.has(ref.kind));
      if (capturable.length > 1) {
        return failure(report, 'ambiguous', `Found ${capturable.length} videos on this page and cannot tell which belongs to the selected student. Use Upload video.`);
      }
    }
    const capturableCount = refs.filter((ref) => CAPTURABLE.has(ref.kind)).length;
    const candidates = capturableCount ? await resolveCandidates(refs, ctx) : [];
    if (!candidates.length) return noCandidateFailure(refs, report, capturableCount > 0);
    state.candidates = candidates;
    report.outcome = 'resolved';
    return {
      ok: true,
      outcome: 'resolved',
      candidates: candidates.map((candidate) => ({ kind: candidate.kind, contentType: candidate.contentType, entryKind: candidate.sameOrigin ? 'canvas' : 'cdn' })),
      studioHosts: studioHostsOf(refs),
      diagnostics: report
    };
  }

  globalThis.findCanvasIntroVideo = async () => {
    try {
      return await findIntroVideo();
    } catch (error) {
      const report = createReport();
      return failure(report, 'error', `Reading this page failed (${error instanceof Error ? error.name : 'unknown error'}). Use Upload video.`);
    }
  };
})();
