(() => {
  // Pure MPEG-DASH manifest (MPD) helpers: parse, pick the audio representation, and
  // expand its segment addresses. Needs DOMParser; makes no network requests.
  const ISO_DURATION = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;
  const TEMPLATE_FIELD = /\$(RepresentationID|Number|Bandwidth|Time)(?:%0(\d+)d)?\$|\$\$/g;
  const CAPTION_TYPES = new Set(['text/vtt', 'application/ttml+xml']);
  const BITS_PER_BYTE = 8;

  function failed(reason) {
    return { ok: false, reason };
  }

  function childrenNamed(element, name) {
    return element ? [...element.children].filter((child) => child.localName === name) : [];
  }

  function firstChild(element, name) {
    return childrenNamed(element, name)[0] || null;
  }

  /** Seconds from an ISO-8601 duration such as PT45.0S or P0DT0H6M40.9S; null when absent. */
  function parseIsoDuration(value) {
    const match = ISO_DURATION.exec(String(value || '').trim());
    if (!match || match[0] === 'P' || match[0] === 'PT') return null;
    const [days, hours, minutes, secs] = match.slice(1).map((part) => Number(part || 0));
    return days * 86400 + hours * 3600 + minutes * 60 + secs;
  }

  function resolveBase(parentUrl, element) {
    const base = firstChild(element, 'BaseURL');
    const text = base?.textContent?.trim();
    try { return text ? new URL(text, parentUrl).href : parentUrl; } catch { return parentUrl; }
  }

  function typeOf(contentType, mimeType) {
    if (contentType) return contentType.toLowerCase();
    const prefix = String(mimeType || '').split('/')[0].toLowerCase();
    return prefix === 'application' ? 'text' : prefix || 'unknown';
  }

  function describeRepresentation(rep, set, setBase) {
    return {
      id: rep.getAttribute('id') || '',
      bandwidth: Number(rep.getAttribute('bandwidth')) || 0,
      mimeType: (rep.getAttribute('mimeType') || set.getAttribute('mimeType') || '').toLowerCase(),
      codecs: (rep.getAttribute('codecs') || set.getAttribute('codecs') || '').toLowerCase(),
      base: resolveBase(setBase, rep),
      element: rep,
      setElement: set
    };
  }

  function describeSet(set, periodBase) {
    const setBase = resolveBase(periodBase, set);
    const representations = childrenNamed(set, 'Representation').map((rep) => describeRepresentation(rep, set, setBase));
    const mimeType = set.getAttribute('mimeType') || representations[0]?.mimeType || '';
    const isProtected = Boolean(firstChild(set, 'ContentProtection')) ||
      childrenNamed(set, 'Representation').some((rep) => firstChild(rep, 'ContentProtection'));
    return { contentType: typeOf(set.getAttribute('contentType'), mimeType), mimeType: mimeType.toLowerCase(), representations, isProtected };
  }

  /** Parses a static single-Period MPD. Live, multi-Period and encrypted manifests are refused. */
  function parseManifest(text, manifestUrl) {
    const doc = new DOMParser().parseFromString(String(text || ''), 'application/xml');
    const mpd = doc.documentElement;
    if (doc.getElementsByTagName('parsererror').length || mpd?.localName !== 'MPD') return failed('unreadable');
    if ((mpd.getAttribute('type') || 'static') === 'dynamic') return failed('live');
    const periods = childrenNamed(mpd, 'Period');
    if (periods.length !== 1) return failed(periods.length ? 'multi-period' : 'no-period');
    const [period] = periods;
    const periodBase = resolveBase(resolveBase(manifestUrl, mpd), period);
    const adaptationSets = childrenNamed(period, 'AdaptationSet').map((set) => describeSet(set, periodBase));
    if (adaptationSets.some((set) => set.isProtected)) return failed('encrypted');
    return {
      ok: true,
      period,
      periods: periods.length,
      durationSeconds: parseIsoDuration(period.getAttribute('duration')) ?? parseIsoDuration(mpd.getAttribute('mediaPresentationDuration')),
      adaptationSets,
      contentTypes: [...new Set(adaptationSets.map((set) => set.contentType))],
      captionTrack: adaptationSets.some((set) => set.contentType === 'text' || CAPTION_TYPES.has(set.mimeType))
    };
  }

  function isAudioSet(set) {
    return set.contentType === 'audio' || set.mimeType.startsWith('audio/') ||
      (set.representations.length > 0 && set.representations.every((rep) => rep.mimeType.startsWith('audio/')));
  }

  function lowestBandwidth(list) {
    return [...list].sort((left, right) => left.bandwidth - right.bandwidth)[0] || null;
  }

  /** Lowest-bandwidth audio representation, else the lowest muxed one that fits maxBytes. */
  function chooseRepresentation(manifest, maxBytes) {
    const audio = lowestBandwidth(manifest.adaptationSets.filter(isAudioSet).flatMap((set) => set.representations));
    if (audio) return { ok: true, kind: 'audio', representation: audio };
    const muxed = lowestBandwidth(manifest.adaptationSets.flatMap((set) => set.representations)
      .filter((rep) => !rep.codecs || rep.codecs.includes('mp4a')));
    if (!muxed) return failed('no-audio');
    const estimate = muxed.bandwidth * (manifest.durationSeconds || 0) / BITS_PER_BYTE;
    if (estimate > maxBytes) return failed('too-large');
    return { ok: true, kind: 'muxed', representation: muxed };
  }

  function fill(template, values) {
    return template.replace(TEMPLATE_FIELD, (whole, name, width) => {
      if (whole === '$$') return '$';
      const value = String(values[name] ?? '');
      return width ? value.padStart(Number(width), '0') : value;
    });
  }

  /** SegmentTemplate attributes inherited Representation, then AdaptationSet, then Period. */
  function templateChain(representation, period) {
    const templates = [representation.element, representation.setElement, period].map((element) => firstChild(element, 'SegmentTemplate')).filter(Boolean);
    return {
      present: templates.length > 0,
      attr: (name) => templates.find((template) => template.hasAttribute(name))?.getAttribute(name) ?? null,
      timeline: templates.map((template) => firstChild(template, 'SegmentTimeline')).find(Boolean) || null
    };
  }

  /** S@r, where r="-1" repeats up to the next S@t or the period end. */
  function repeatCount(item, next, time, duration, endTime) {
    const repeat = Number(item.getAttribute('r') || 0);
    if (repeat >= 0) return repeat;
    const nextStart = next?.hasAttribute('t') ? Number(next.getAttribute('t')) : endTime;
    return Math.max(0, Math.ceil((nextStart - time) / duration) - 1);
  }

  /** [{ number, time }] from a SegmentTimeline, including r="-1" open repeats. */
  function timelineEntries(timeline, startNumber, endTime, maxSegments) {
    const entries = [];
    const list = childrenNamed(timeline, 'S');
    let time = 0;
    for (let index = 0; index < list.length && entries.length <= maxSegments; index += 1) {
      const item = list[index];
      if (item.hasAttribute('t')) time = Number(item.getAttribute('t'));
      const duration = Number(item.getAttribute('d')) || 0;
      if (duration <= 0) break;
      const repeat = repeatCount(item, list[index + 1], time, duration, endTime);
      for (let step = 0; step <= repeat && entries.length <= maxSegments; step += 1) {
        entries.push({ number: startNumber + entries.length, time });
        time += duration;
      }
    }
    return entries;
  }

  function templateEntries(chain, manifest, maxSegments) {
    const timescale = Number(chain.attr('timescale')) || 1;
    const startNumber = Number(chain.attr('startNumber') ?? 1);
    const endTime = (manifest.durationSeconds || 0) * timescale;
    if (chain.timeline) return timelineEntries(chain.timeline, startNumber, endTime, maxSegments);
    const duration = Number(chain.attr('duration')) || 0;
    if (duration <= 0 || !manifest.durationSeconds) return [];
    const count = Math.ceil(endTime / duration);
    if (count > maxSegments) return null;
    return Array.from({ length: count }, (_, index) => ({ number: startNumber + index, time: index * duration }));
  }

  function absolute(url, base) {
    return new URL(url, base).href;
  }

  function listOrSingle(representation) {
    const list = firstChild(representation.element, 'SegmentList') || firstChild(representation.setElement, 'SegmentList');
    if (!list) return { initUrl: null, mediaUrls: [representation.base] };
    const init = firstChild(list, 'Initialization')?.getAttribute('sourceURL');
    return {
      initUrl: init ? absolute(init, representation.base) : null,
      mediaUrls: childrenNamed(list, 'SegmentURL').map((item) => item.getAttribute('media')).filter(Boolean).map((url) => absolute(url, representation.base))
    };
  }

  /** Absolute init and media URLs for one representation, in playback order. */
  function expandSegments(manifest, representation, maxSegments) {
    const chain = templateChain(representation, manifest.period);
    let urls;
    if (chain.present && chain.attr('media')) {
      const entries = templateEntries(chain, manifest, maxSegments);
      // null or one entry past the limit both mean the representation is too long.
      if (!entries || entries.length > maxSegments) return failed('too-many-segments');
      const values = { RepresentationID: representation.id, Bandwidth: representation.bandwidth };
      const init = chain.attr('initialization');
      urls = {
        initUrl: init ? absolute(fill(init, values), representation.base) : null,
        mediaUrls: entries.map((entry) => absolute(fill(chain.attr('media'), { ...values, Number: entry.number, Time: entry.time }), representation.base))
      };
    } else {
      urls = listOrSingle(representation);
    }
    if (!urls.mediaUrls.length) return failed('no-segments');
    if (urls.mediaUrls.length > maxSegments) return failed('too-many-segments');
    return { ok: true, ...urls, count: urls.mediaUrls.length, durationSeconds: manifest.durationSeconds };
  }

  globalThis.cgaDashManifest = Object.freeze({ parseManifest, chooseRepresentation, expandSegments, parseIsoDuration });
})();
