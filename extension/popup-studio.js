(() => {
  // Canvas Studio fallback for "Introduction video only". It finds the frame that is
  // playing the student's Studio video, asks for optional Studio access when Chrome
  // cannot reach that frame yet, and runs the audio-only DASH capture inside it.
  // Only counts, hosts and fixed words leave the page; URLs stay in the frame.
  const FRAME_SCRIPTS = ['mp4-boxes.js', 'dash-manifest.js', 'canvas-media-transfer.js', 'studio-dash-capture.js'];
  const MAX_REPORTED_HOSTS = 5;
  const PROGRESS_INTERVAL_MS = 1000;
  const MEBIBYTE = 1024 * 1024;
  const NOT_PLAYED = "Press play on the student's video for a second, then select Capture and import again.";
  const AMBIGUOUS = "Found more than one Studio player with loaded video. Reload SpeedGrader, play only this student's video for a second, and capture again.";
  const UNREACHED_HINT = 'If it still fails, copy the report below and share it: the player may be on a host the extension cannot read yet.';
  const NEEDS_PERMISSION = 'This video is in Canvas Studio. Select Allow access to Canvas Studio below, approve the Chrome prompt, then capture again.';

  /** Runs in every frame (isolated world). Self-contained, so maxHosts arrives as an argument. */
  function probeFrame(maxHosts) {
    const pathOf = (raw) => {
      try { return new URL(raw).pathname; } catch { return ''; }
    };
    const isManifestLike = (path, initiatorType) => {
      if (/\/web-app-manifest\/|manifest\.json$/i.test(path)) return false;
      return /\.mpd$/i.test(path) || (/manifest/i.test(path) && ['xmlhttprequest', 'fetch'].includes(initiatorType));
    };
    const entries = performance.getEntriesByType('resource').map((entry) => ({ path: pathOf(entry.name), type: entry.initiatorType }));
    const segmentEntries = entries.filter((entry) => /\/(init-stream\d+|chunk-stream\d+-\d+)\.m4s$/.test(entry.path)).length;
    const manifestLikeEntries = entries.filter((entry) => isManifestLike(entry.path, entry.type)).length;
    const frameHost = (src) => {
      try {
        const url = new URL(src || 'about:blank', location.href);
        const inner = /\/external_tools\/retrieve/.test(url.pathname) ? url.searchParams.get('url') : null;
        return inner ? new URL(inner).host : url.host || 'unknown';
      } catch { return 'unknown'; }
    };
    const inaccessible = [];
    for (const frame of document.querySelectorAll('iframe')) {
      let doc = null;
      try { doc = frame.contentDocument; } catch { doc = null; }
      if (!doc) inaccessible.push(frameHost(frame.getAttribute('src')));
    }
    const videos = [...document.querySelectorAll('video')];
    return {
      host: location.host, isTop: window === window.top, videos: videos.length,
      playedVideos: videos.filter((video) => video.currentTime > 0 || video.played.length > 0).length,
      blobVideos: videos.filter((video) => /^blob:/i.test(video.currentSrc || video.src || '')).length,
      segmentEntries, manifestLikeEntries, inaccessibleChildHosts: [...new Set(inaccessible)].slice(0, maxHosts)
    };
  }

  /** Runs in the selected frame's MAIN world: the player's own DASH source, if it exposes one. */
  function playerStateProbe() {
    const libraries = ['videojs', 'dashjs', 'shaka'].filter((name) => typeof globalThis[name] !== 'undefined');
    try {
      const players = globalThis.videojs?.getPlayers?.() || {};
      for (const player of Object.values(players)) {
        const source = player?.currentSource?.();
        if (typeof source?.src === 'string' && (/dash/i.test(String(source.type || '')) || /\.mpd|manifest/i.test(source.src))) {
          return { url: source.src, libraries };
        }
      }
    } catch (error) {
      // The page's player object threw; the other discovery sources still run.
      libraries.push(`probe-${error instanceof Error ? error.name : 'error'}`.toLowerCase());
    }
    return { url: null, libraries };
  }

  function patternHost(pattern) {
    return (/^[a-z*]+:\/\/([^/:]+)/i.exec(pattern) || [])[1]?.toLowerCase() || '';
  }

  function hostName(host) {
    return String(host || '').split(':')[0].toLowerCase();
  }

  function optionalOrigins() {
    const declared = chrome.runtime.getManifest().optional_host_permissions;
    return Array.isArray(declared) ? declared.filter((origin) => typeof origin === 'string') : [];
  }

  async function probeAllFrames(tabId) {
    try {
      return await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: probeFrame, args: [MAX_REPORTED_HOSTS] });
    } catch (error) {
      // A frame Chrome refused can fail the whole call; the top frame is always allowed.
      if (!(error instanceof Error)) throw error;
      return chrome.scripting.executeScript({ target: { tabId }, func: probeFrame, args: [MAX_REPORTED_HOSTS] });
    }
  }

  function framesByHost(probes, topHost) {
    const counts = {};
    for (const probe of probes) {
      const key = probe.host === topHost ? '(canvas)' : probe.host;
      counts[key] = (counts[key] || 0) + 1;
    }
    return counts;
  }

  /** Frames with DASH requests win; otherwise a frame whose streamed video has played. */
  function selectFrame(probes) {
    const dashFrames = probes.filter((probe) => probe.segmentEntries + probe.manifestLikeEntries > 0);
    const playedDash = dashFrames.filter((probe) => probe.playedVideos > 0);
    const played = probes.filter((probe) => probe.blobVideos > 0 && probe.playedVideos > 0);
    const pool = dashFrames.length ? (playedDash.length ? playedDash : dashFrames) : played;
    if (pool.length > 1) return { ok: false, outcome: 'studio-ambiguous', message: AMBIGUOUS };
    if (!pool.length) return { ok: false, outcome: 'none' };
    return { ok: true, probe: pool[0], hasDash: dashFrames.length > 0 };
  }

  async function permissionState(origins) {
    if (!origins.length) return 'not-needed';
    return (await chrome.permissions.contains({ origins })) ? 'granted' : 'missing';
  }

  async function survey(tabId, studioHosts) {
    const injections = (await probeAllFrames(tabId)).filter((item) => item?.result);
    const probes = injections.map((item) => ({ ...item.result, frameId: item.frameId }));
    const topHost = probes.find((probe) => probe.isTop)?.host || '';
    const inaccessible = [...new Set(probes.flatMap((probe) => probe.inaccessibleChildHosts || []))]
      .filter((host) => host !== topHost);
    const wanted = new Set([...studioHosts, ...inaccessible].map(hostName));
    const origins = optionalOrigins().filter((origin) => wanted.has(patternHost(origin)));
    const optionalHosts = new Set(optionalOrigins().map(patternHost));
    const reached = new Set(probes.map((probe) => hostName(probe.host)));
    const report = {
      framesByHost: framesByHost(probes, topHost),
      inaccessibleFrameHosts: inaccessible.slice(0, MAX_REPORTED_HOSTS),
      // Cross-origin frames Chrome would not let the extension into (no matching permission).
      unreachedFrameHosts: inaccessible.filter((host) => !reached.has(hostName(host))).slice(0, MAX_REPORTED_HOSTS),
      permission: await permissionState(origins)
    };
    const studioEvidence = studioHosts.length > 0 || probes.some((probe) => !probe.isTop && optionalHosts.has(hostName(probe.host)));
    return { probes, origins, report, studioEvidence };
  }

  async function inFrame(tabId, frameId, func, args = [], world = 'ISOLATED') {
    const [injection] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func, args, world });
    return injection?.result;
  }

  async function runInFrame(tabId, frameId, maxBytes, setStatus) {
    const playerState = await inFrame(tabId, frameId, playerStateProbe, [], 'MAIN') || { url: null, libraries: [] };
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: FRAME_SCRIPTS });
    setStatus('Downloading the Studio audio…');
    const timer = setInterval(() => {
      void inFrame(tabId, frameId, () => globalThis.canvasIntroVideoProgress()).then((progress) => {
        if (progress) setStatus(`Downloading the Studio audio… ${(progress.receivedBytes / MEBIBYTE).toFixed(1)} MB`);
      }, skippedProgressRead);
    }, PROGRESS_INTERVAL_MS);
    try {
      const result = await inFrame(tabId, frameId, (options) => globalThis.captureStudioDashAudio(options),
        [{ maxBytes, playerStateManifestUrl: playerState.url }]);
      return { result, libraries: playerState.libraries };
    } finally {
      clearInterval(timer);
    }
  }

  function skippedProgressRead() {
    // A missed progress read only skips one status update; the next tick retries.
  }

  function finish(base, extra) {
    return { ok: false, frameId: null, downloaded: null, origins: [], ...base, ...extra, studioReport: { ...base.studioReport, ...extra.studioReport } };
  }

  /** No player frame: ask for access, report "not played", or keep the original failure. */
  function noFrameResult(found, frame) {
    const probeStop = { studioReport: { stoppedAt: 'probe' } };
    if (found.report.permission === 'missing') {
      return { outcome: 'needs-permission', message: NEEDS_PERMISSION, origins: found.origins, studioReport: { stoppedAt: 'permission' } };
    }
    if (frame.outcome !== 'none') return { outcome: frame.outcome, message: frame.message, ...probeStop };
    const message = found.report.unreachedFrameHosts.length ? `${NOT_PLAYED} ${UNREACHED_HINT}` : NOT_PLAYED;
    return { outcome: found.studioEvidence ? 'studio-not-played' : 'no-player-evidence', message, ...probeStop };
  }

  function frameFailure(found, frame, result) {
    const outcome = result?.outcome || 'error';
    const evidence = found.studioEvidence || frame.hasDash;
    return {
      outcome: outcome === 'studio-not-played' && !evidence ? 'no-player-evidence' : outcome,
      message: result?.message || 'The Studio audio could not be captured.'
    };
  }

  /** Captures the Studio audio; outcome 'no-player-evidence' means "keep the original failure". */
  async function capture({ tabId, maxBytes, studioHosts = [], setStatus }) {
    const found = await survey(tabId, studioHosts);
    const base = { studioReport: found.report };
    const frame = selectFrame(found.probes);
    if (!frame.ok) return finish(base, noFrameResult(found, frame));
    const frameId = frame.probe.frameId;
    const { result, libraries } = await runInFrame(tabId, frameId, maxBytes, setStatus);
    const studioReport = { ...result?.diagnostics, playerLibraries: libraries };
    if (!result?.ok) return finish(base, { ...frameFailure(found, frame, result), frameId, studioReport });
    const downloaded = { bytes: result.bytes, contentType: result.contentType, sourceKind: 'studio' };
    return finish(base, { ok: true, outcome: 'captured', frameId, downloaded, studioReport });
  }

  globalThis.introVideoStudio = Object.freeze({ capture });
})();
