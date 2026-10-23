(() => {
  // Minimal ISO-BMFF (MP4) box reader for DASH init and media segments. Pure: no DOM,
  // no network. It reads only the boxes needed to tell audio from video, the timescale,
  // the duration, each fragment's decode time, and whether a track is encrypted.
  const MAX_BOX_DEPTH = 6;
  const BOX_HEADER_BYTES = 8;
  const LARGE_SIZE_BYTES = 8;
  const FULL_BOX_HEADER_BYTES = 4;
  const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf', 'edts', 'dinf']);
  const ENCRYPTED_ENTRIES = new Set(['enca', 'encv']);

  function view(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  function fourCc(bytes, offset) {
    return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  }

  function readUint64(data, offset) {
    return data.getUint32(offset) * 2 ** 32 + data.getUint32(offset + 4);
  }

  /** Top-level boxes between start and end: { type, start, bodyStart, end }. */
  function readBoxes(bytes, start = 0, end = bytes.byteLength) {
    const data = view(bytes);
    const boxes = [];
    let offset = start;
    while (offset + BOX_HEADER_BYTES <= end) {
      let size = data.getUint32(offset);
      const type = fourCc(bytes, offset + 4);
      let bodyStart = offset + BOX_HEADER_BYTES;
      if (size === 1) {
        if (bodyStart + LARGE_SIZE_BYTES > end) break;
        size = readUint64(data, bodyStart);
        bodyStart += LARGE_SIZE_BYTES;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < bodyStart - offset || offset + size > end) break;
      boxes.push({ type, start: offset, bodyStart, end: offset + size });
      offset += size;
    }
    return boxes;
  }

  /** Every box reached by following the type path, e.g. ['moov', 'trak', 'mdia', 'hdlr']. */
  function findPath(bytes, path, box = null, depth = 0) {
    if (depth >= MAX_BOX_DEPTH || !path.length) return [];
    const children = box ? readBoxes(bytes, box.bodyStart, box.end) : readBoxes(bytes);
    const matches = children.filter((child) => child.type === path[0]);
    if (path.length === 1) return matches;
    return matches.filter((child) => CONTAINERS.has(child.type))
      .flatMap((child) => findPath(bytes, path.slice(1), child, depth + 1));
  }

  /** Handler type of each track: 'soun' for audio, 'vide' for video. */
  function handlerTypes(bytes) {
    // hdlr body: version/flags (4), pre_defined (4), then handler_type.
    return findPath(bytes, ['moov', 'trak', 'mdia', 'hdlr'])
      .filter((box) => box.bodyStart + 12 <= box.end)
      .map((box) => fourCc(bytes, box.bodyStart + 8));
  }

  /** { timescale, duration } from a full box laid out like mdhd or mvhd. */
  function timeHeader(bytes, box) {
    const data = view(bytes);
    const version = bytes[box.bodyStart];
    const base = box.bodyStart + FULL_BOX_HEADER_BYTES;
    if (version === 1 && base + 28 <= box.end) return { timescale: data.getUint32(base + 16), duration: readUint64(data, base + 20) };
    if (version === 0 && base + 16 <= box.end) return { timescale: data.getUint32(base + 8), duration: data.getUint32(base + 12) };
    return { timescale: 0, duration: 0 };
  }

  /** Media timescale of the first track whose handler matches (or the first track). */
  function trackTimescale(bytes, handler = null) {
    for (const trak of findPath(bytes, ['moov', 'trak'])) {
      const hdlr = findPath(bytes, ['mdia', 'hdlr'], trak)[0];
      if (handler && (!hdlr || fourCc(bytes, hdlr.bodyStart + 8) !== handler)) continue;
      const mdhd = findPath(bytes, ['mdia', 'mdhd'], trak)[0];
      if (mdhd) return timeHeader(bytes, mdhd).timescale || null;
    }
    return null;
  }

  function seconds(header) {
    return header.timescale > 0 && header.duration > 0 ? header.duration / header.timescale : null;
  }

  /** Presentation length from mehd, then mvhd, then the first mdhd; null when unknown. */
  function movieDurationSeconds(bytes) {
    const mvhd = findPath(bytes, ['moov', 'mvhd'])[0];
    const movie = mvhd ? timeHeader(bytes, mvhd) : { timescale: 0, duration: 0 };
    const mehd = findPath(bytes, ['moov', 'mvex', 'mehd'])[0];
    if (mehd && movie.timescale > 0) {
      const data = view(bytes);
      const fragment = bytes[mehd.bodyStart] === 1
        ? readUint64(data, mehd.bodyStart + FULL_BOX_HEADER_BYTES)
        : data.getUint32(mehd.bodyStart + FULL_BOX_HEADER_BYTES);
      if (fragment > 0) return fragment / movie.timescale;
    }
    const fromMovie = seconds(movie);
    if (fromMovie) return fromMovie;
    const mdhd = findPath(bytes, ['moov', 'trak', 'mdia', 'mdhd'])[0];
    return mdhd ? seconds(timeHeader(bytes, mdhd)) : null;
  }

  /** track_ID (from tkhd) of the first track whose handler matches, or null. */
  function trackId(bytes, handler) {
    for (const trak of findPath(bytes, ['moov', 'trak'])) {
      const hdlr = findPath(bytes, ['mdia', 'hdlr'], trak)[0];
      const tkhd = findPath(bytes, ['tkhd'], trak)[0];
      if (!hdlr || !tkhd || fourCc(bytes, hdlr.bodyStart + 8) !== handler) continue;
      // tkhd: version/flags (4), creation and modification times (4 or 8 each), then track_ID.
      const offset = tkhd.bodyStart + (bytes[tkhd.bodyStart] === 1 ? 20 : 12);
      return offset + 4 <= tkhd.end ? view(bytes).getUint32(offset) : null;
    }
    return null;
  }

  function trafFor(bytes, wantedTrackId) {
    const trafs = findPath(bytes, ['moof', 'traf']);
    if (wantedTrackId === null || wantedTrackId === undefined) return trafs[0] || null;
    // tfhd: version/flags (4), then track_ID.
    return trafs.find((traf) => {
      const tfhd = findPath(bytes, ['tfhd'], traf)[0];
      return tfhd && tfhd.bodyStart + 8 <= tfhd.end && view(bytes).getUint32(tfhd.bodyStart + 4) === wantedTrackId;
    }) || null;
  }

  /** baseMediaDecodeTime of the fragment for one track (or the first track) in a media segment. */
  function firstDecodeTime(bytes, wantedTrackId = null) {
    const traf = trafFor(bytes, wantedTrackId);
    const tfdt = traf ? findPath(bytes, ['tfdt'], traf)[0] : null;
    if (!tfdt) return null;
    const data = view(bytes);
    const offset = tfdt.bodyStart + FULL_BOX_HEADER_BYTES;
    if (bytes[tfdt.bodyStart] === 1) return offset + 8 <= tfdt.end ? readUint64(data, offset) : null;
    return offset + 4 <= tfdt.end ? data.getUint32(offset) : null;
  }

  /** True when the init segment declares protection (pssh, enca or encv). */
  function isEncrypted(bytes) {
    if (findPath(bytes, ['moov', 'pssh']).length) return true;
    // stsd body: version/flags (4) and entry_count (4), then the sample entry boxes.
    return findPath(bytes, ['moov', 'trak', 'mdia', 'minf', 'stbl', 'stsd'])
      .some((stsd) => readBoxes(bytes, stsd.bodyStart + 8, stsd.end).some((entry) => ENCRYPTED_ENTRIES.has(entry.type)));
  }

  globalThis.cgaMp4Boxes = Object.freeze({ readBoxes, handlerTypes, trackTimescale, trackId, movieDurationSeconds, firstDecodeTime, isEncrypted });
})();
