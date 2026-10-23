(() => {
  // Downloads one resolved candidate inside the Canvas page (which carries the
  // user's Canvas session) and hands it to the popup in base64 slices. The Blob
  // lives only in this isolated world and is released after use or 10 minutes.
  const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
  const RELEASE_AFTER_MS = 10 * 60 * 1000;
  const MEBIBYTE = 1024 * 1024;

  const state = globalThis.__cgaIntroVideo || (globalThis.__cgaIntroVideo = {});

  function release() {
    if (state.releaseTimer) clearTimeout(state.releaseTimer);
    state.releaseTimer = null;
    state.blob = null;
    state.contentType = null;
    state.sourceKind = null;
    state.progress = { receivedBytes: 0, totalBytes: 0 };
  }

  function megabytes(bytes) {
    return (bytes / MEBIBYTE).toFixed(1);
  }

  function tooLarge(bytes, maxBytes, exact) {
    const size = exact ? `${megabytes(bytes)} MB` : `more than ${megabytes(maxBytes)} MB`;
    return {
      ok: false,
      outcome: 'too-large',
      message: `This video is ${size}, larger than the ${megabytes(maxBytes)} MB limit. Download a smaller version or raise INTRO_VIDEO_MAX_BYTES.`
    };
  }

  function blocked(candidate) {
    return {
      ok: false,
      outcome: 'download-blocked',
      host: candidate.host,
      message: `Canvas would not let the extension download this video (from ${candidate.host}). Download it from SpeedGrader and use Upload video.`
    };
  }

  async function readBody(response, maxBytes) {
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      state.progress.receivedBytes = received;
      if (received > maxBytes) {
        await reader.cancel();
        return { chunks: null, received };
      }
      chunks.push(value);
    }
    return { chunks, received };
  }

  /** Uses the response's video/audio type, else the candidate's type, else octet-stream. */
  function responseMediaType(response, candidate) {
    const headerType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (/^(video|audio)\//.test(headerType)) return headerType;
    return candidate.contentType || headerType || 'application/octet-stream';
  }

  async function download(candidate, maxBytes, signal) {
    const response = await fetch(candidate.url, {
      method: 'GET',
      mode: 'cors',
      credentials: candidate.sameOrigin ? 'same-origin' : 'omit',
      redirect: 'follow',
      signal
    });
    if (!response.ok || !response.body) {
      return { ok: false, outcome: 'http-error', host: candidate.host, message: `Canvas answered ${response.status} when downloading the video from ${candidate.host}.` };
    }
    const total = Number(response.headers.get('content-length')) || 0;
    state.progress = { receivedBytes: 0, totalBytes: total };
    if (total > maxBytes) {
      await response.body.cancel();
      return tooLarge(total, maxBytes, true);
    }
    const { chunks } = await readBody(response, maxBytes);
    if (!chunks) return tooLarge(0, maxBytes, false);
    const type = responseMediaType(response, candidate);
    return holdBlob(new Blob(chunks, { type }), type, candidate.kind);
  }

  /** Keeps one finished download (Canvas file or assembled Studio audio) until it is read or expires. */
  function holdBlob(blob, contentType, sourceKind) {
    if (state.releaseTimer) clearTimeout(state.releaseTimer);
    state.blob = blob;
    state.contentType = contentType;
    state.sourceKind = sourceKind;
    state.releaseTimer = setTimeout(release, RELEASE_AFTER_MS);
    return { ok: true, bytes: blob.size, contentType, sourceKind };
  }

  globalThis.holdCanvasIntroVideoBlob = holdBlob;

  globalThis.downloadCanvasIntroVideo = async ({ candidateIndex, maxBytes }) => {
    release();
    const candidate = state.candidates?.[candidateIndex];
    if (!candidate) return { ok: false, outcome: 'missing', message: 'The video to download was not found. Capture again.' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      return await download(candidate, maxBytes, controller.signal);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        return { ok: false, outcome: 'timeout', message: 'Downloading the video from Canvas took longer than 10 minutes. Download it and use Upload video.' };
      }
      // fetch reports CORS refusals and network failures as TypeError.
      return blocked(candidate);
    } finally {
      clearTimeout(timer);
    }
  };

  globalThis.readCanvasIntroVideoChunk = (index, chunkBytes) => new Promise((resolve, reject) => {
    if (!state.blob) {
      reject(new Error('The downloaded video was released. Capture again.'));
      return;
    }
    const start = index * chunkBytes;
    const end = Math.min(state.blob.size, start + chunkBytes);
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || '');
      resolve({ data: text.slice(text.indexOf(',') + 1), done: end >= state.blob.size });
    };
    reader.onerror = () => reject(new Error('The downloaded video could not be read.'));
    reader.readAsDataURL(state.blob.slice(start, end));
  });

  globalThis.canvasIntroVideoProgress = () => ({
    receivedBytes: state.progress?.receivedBytes || 0,
    totalBytes: state.progress?.totalBytes || 0
  });

  globalThis.releaseCanvasIntroVideo = () => {
    release();
    state.candidates = [];
    return true;
  };
})();
