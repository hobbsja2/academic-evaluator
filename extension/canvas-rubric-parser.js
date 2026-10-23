(() => {
  const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const MAX_ASSIGNMENT_DIRECTIONS_LENGTH = 50_000;

  const RUBRIC_SELECTORS = [
    '#rubric_full',
    '#rubric_holder',
    '#rubric',
    '.rubric_table',
    '[data-testid="rubric"]',
    '[data-testid="rubric-table"]',
    '[data-testid="rubric-assessment"]',
    '.rubric-assessment',
    'table[class~="rubric"]'
  ];
  const CRITERION_SELECTORS = [
    'tr.criterion',
    'tr.rubric-criterion',
    '.rubric-criterion[role="row"]',
    '[role="row"][data-criterion-id]',
    '[role="row"][data-testid="rubric-criterion"]',
    '[role="row"][data-testid="rubric-criterion-row"]',
    '[role="row"][data-testid*="criterion"]',
    '[role="listitem"][data-testid="rubric-criterion"]',
    '[role="listitem"][data-testid*="criterion"]',
    'section[data-testid="rubric-criterion"]',
    '[data-testid="rubric-criterion-row"]',
    '[data-testid="rubric-criterion"][data-criterion-id]',
    'tr[data-criterion-id]',
    'tr[id^="criterion_"]',
    'div.criterion[data-criterion-id]',
    'div.criterion[id^="criterion_"]'
  ];
  const RATING_SELECTORS = [
    '.ratings > .rating',
    'td.rating',
    '.rubric-rating',
    '[role="listitem"][data-testid="rubric-rating"]',
    '[role="listitem"][data-testid="rating-card"]',
    '[role="listitem"][data-testid*="rating"]',
    '[role="radio"][data-testid="rubric-rating"]',
    '[role="radio"][data-testid*="rating"]',
    '[role="radio"][data-rating-id]',
    '[data-testid="rubric-rating"][data-rating-id]',
    '[data-testid="rating-card"][data-rating-id]',
    'button[data-rating-id]',
    'td[data-rating-id]'
  ];

  function firstMatch(root, selectors) {
    for (const selector of selectors) {
      try {
        const node = root.querySelector(selector);
        if (node) return { node, selector };
      } catch {
        // Ignore unsupported selectors so capture fails safely on older embedded browsers.
      }
    }
    return { node: null, selector: null };
  }

  function uniqueMatches(root, selectors) {
    const nodes = [];
    const seen = new Set();
    const matchedSelectors = [];
    for (const selector of selectors) {
      let matches = [];
      try {
        matches = [...root.querySelectorAll(selector)];
      } catch {
        continue;
      }
      if (matches.length) matchedSelectors.push(selector);
      for (const node of matches) {
        if (!seen.has(node)) {
          seen.add(node);
          nodes.push(node);
        }
      }
    }
    return { nodes, matchedSelectors };
  }

  const text = (root, selectors) => clean(firstMatch(root, selectors).node?.textContent);

  function isExplicitlyHidden(node) {
    for (let current = node; current instanceof Element; current = current.parentElement) {
      if (current.matches('template, [hidden], [aria-hidden="true"]')) return true;
      if (current.style?.display === 'none' || current.style?.visibility === 'hidden') return true;
      if (current === document.documentElement) break;
    }
    return false;
  }

  function outermost(nodes) {
    return nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
  }

  function stableId(node, kind, fallback) {
    return clean(
      node.getAttribute('id') ||
      node.getAttribute('data-id') ||
      node.getAttribute(`data-${kind}-id`)
    ) || fallback;
  }

  function pointValue(candidates) {
    let invalid = false;
    for (const candidate of candidates) {
      const value = clean(candidate.value).replace(/,/g, '');
      if (!value) continue;
      const pointsMatch = value.match(/(-?\d+(?:\.\d+)?)\s*(?:points?|pts?)\b/i);
      const genericMatch = candidate.explicit ? value.match(/-?\d+(?:\.\d+)?/) : null;
      const match = pointsMatch || genericMatch;
      if (!match) {
        if (candidate.explicit) invalid = true;
        continue;
      }
      const parsed = Number(match[1] ?? match[0]);
      if (Number.isFinite(parsed) && parsed >= 0) return { value: parsed, invalid };
      invalid = true;
    }
    return { value: null, invalid };
  }

  function pointsFrom(root, selectors, rootAttributes = []) {
    const candidates = rootAttributes.map((attribute) => ({
      value: root.getAttribute(attribute),
      explicit: true
    }));
    const { nodes } = uniqueMatches(root, selectors);
    for (const node of nodes) {
      for (const attribute of ['data-points', 'data-value', 'value', 'aria-label', 'title']) {
        if (node.hasAttribute(attribute)) {
          candidates.push({ value: node.getAttribute(attribute), explicit: true });
        }
      }
      candidates.push({ value: node.textContent, explicit: false });
    }
    return pointValue(candidates);
  }

  function safeUrlDetails(value) {
    const empty = { courseId: null, assignmentId: null, sourceUrl: null, origin: null };
    try {
      const url = new URL(value);
      const activeOrigin = new URL(location.origin);
      if (!['http:', 'https:'].includes(url.protocol) ||
          !['http:', 'https:'].includes(activeOrigin.protocol) ||
          url.origin !== activeOrigin.origin || url.username || url.password) {
        return empty;
      }
      const decode = (part) => {
        if (!part) return null;
        try {
          return clean(decodeURIComponent(part)) || null;
        } catch {
          return null;
        }
      };
      const assignmentMatch = url.pathname.match(
        /\/courses\/([^/]+)\/assignments\/([^/]+)(?:\/|$)/i
      );
      const speedGraderMatch = url.pathname.match(
        /\/courses\/([^/]+)\/gradebook\/speed_grader\/?$/i
      );
      const courseId = decode(assignmentMatch?.[1] || speedGraderMatch?.[1]);
      const assignmentId = assignmentMatch
        ? decode(assignmentMatch[2])
        : speedGraderMatch
          ? decode(url.searchParams.get('assignment_id') || url.searchParams.get('assignmentId'))
          : null;
      url.search = '';
      url.hash = '';
      return {
        courseId,
        assignmentId,
        sourceUrl: `${url.origin}${url.pathname}`,
        origin: url.origin
      };
    } catch {
      return empty;
    }
  }

  function preservedString(value) {
    return typeof value === 'string' && value.trim() ? value : null;
  }

  function htmlToPlainText(value) {
    const source = preservedString(value);
    if (!source) return null;
    try {
      const parsed = new DOMParser().parseFromString(source, 'text/html');
      const blocks = new Set([
        'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DIV', 'DL', 'FIELDSET', 'FIGURE',
        'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI',
        'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TR', 'UL'
      ]);
      let output = '';
      const newline = () => {
        if (output && !output.endsWith('\n')) output += '\n';
      };
      const visit = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          output += node.nodeValue || '';
          return;
        }
        if (!(node instanceof Element)) return;
        if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG'].includes(node.tagName)) return;
        if (node.tagName === 'BR') {
          newline();
          return;
        }
        const block = blocks.has(node.tagName);
        if (block) newline();
        for (const child of node.childNodes) visit(child);
        if (block) newline();
      };
      for (const child of parsed.body.childNodes) visit(child);
      const plainText = output
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return plainText || null;
    } catch {
      return null;
    }
  }

  function boundedPlainText(value) {
    const plainText = htmlToPlainText(value);
    return plainText ? plainText.slice(0, MAX_ASSIGNMENT_DIRECTIONS_LENGTH) : null;
  }

  function assignmentDirectionsFromPage() {
    const selectors = [
      '#assignment_show .description.user_content',
      '#assignment_show .assignment_description',
      '#assignment_description',
      '[data-testid="assignment-description"]',
      '.assignment-description .user_content',
      '.assignment-description'
    ];
    const { node } = firstMatch(document, selectors);
    if (node && !isExplicitlyHidden(node)) return boundedPlainText(node.innerHTML);

    const frames = document.querySelectorAll([
      '#assignment_show iframe.user_content_iframe',
      '#assignment_show .description iframe',
      '#assignment_description iframe',
      'iframe[data-testid="assignment-description"]'
    ].join(', '));
    for (const frame of frames) {
      if (isExplicitlyHidden(frame)) continue;
      try {
        const body = frame.contentDocument?.body;
        const directions = body ? boundedPlainText(body.innerHTML) : null;
        if (directions) return directions;
      } catch {
        // Cross-origin assignment frames remain inaccessible; the Canvas API fallback may still work.
      }
    }
    return null;
  }

  function assignmentDirectionsFromApi(assignment, diagnostics) {
    const assignmentDirections = boundedPlainText(assignment.description);
    diagnostics.assignmentDirectionsCaptured = Boolean(assignmentDirections);
    return assignmentDirections;
  }

  function directionsOnlyResult(urlDetails, assignmentName, assignmentDirections, diagnostics) {
    if (!urlDetails.courseId || !urlDetails.assignmentId || !assignmentDirections) return null;
    diagnostics.assignmentDirectionsCaptured = true;
    return {
      ok: true,
      captureType: 'directions-only',
      data: {
        courseId: urlDetails.courseId,
        assignmentId: urlDetails.assignmentId,
        courseName: namesFromPage().courseName,
        assignmentName: assignmentName || namesFromPage().assignmentName,
        assignmentDirections,
        sourceUrl: urlDetails.sourceUrl,
        capturedAt: new Date().toISOString()
      },
      diagnostics
    };
  }

  function jsonObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  }

  function jsonId(value, fallback) {
    if (typeof value === 'string') return clean(value) || fallback;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    return fallback;
  }

  function jsonPoints(value) {
    if (value === null || value === undefined || value === '') {
      return { value: null, invalid: false };
    }
    const parsed = typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value)
        ? Number(value)
        : Number.NaN;
    return Number.isFinite(parsed) && parsed >= 0
      ? { value: parsed, invalid: false }
      : { value: null, invalid: true };
  }

  function parseApiRating(value, index, criterionId) {
    const rating = jsonObject(value);
    if (!rating) return null;
    const points = jsonPoints(rating.points);
    const name = preservedString(rating.description);
    const description = htmlToPlainText(rating.long_description);
    const data = {
      id: jsonId(rating.id, `${criterionId}-rating-${index + 1}`),
      name,
      description,
      points: points.value
    };
    return {
      data,
      meaningful: Boolean(name || description || points.value !== null),
      missingDescription: !description,
      invalidPoint: points.invalid
    };
  }

  function parseApiCriterion(value, index) {
    const criterion = jsonObject(value);
    if (!criterion) {
      return { data: null, meaningful: false, malformed: true };
    }
    const criterionId = jsonId(criterion.id, `criterion-${index + 1}`);
    const parsedRatings = Array.isArray(criterion.ratings)
      ? criterion.ratings.map((rating, ratingIndex) =>
        parseApiRating(rating, ratingIndex, criterionId)).filter(Boolean)
      : [];
    const ratings = parsedRatings.filter((rating) => rating.meaningful)
      .map((rating) => rating.data);
    const maximum = jsonPoints(criterion.points);
    const name = preservedString(criterion.description);
    const description = htmlToPlainText(criterion.long_description);
    return {
      data: {
        id: criterionId,
        name,
        description,
        maximumPoints: maximum.value,
        ratings
      },
      meaningful: Boolean(name || description || ratings.length),
      malformed: !name && !description,
      missingRatings: ratings.length === 0,
      missingMaximum: maximum.value === null,
      missingRatingDescriptions: parsedRatings.filter((rating) =>
        rating.meaningful && rating.missingDescription).length,
      invalidPointCount: Number(maximum.invalid) + parsedRatings.filter((rating) =>
        rating.invalidPoint).length
    };
  }

  function normalizeApiAssignment(value, urlDetails, diagnostics) {
    const assignment = jsonObject(value);
    const rubric = assignment && Array.isArray(assignment.rubric) ? assignment.rubric : null;
    if (!assignment || !rubric) return null;
    const parsed = rubric.map(parseApiCriterion);
    const usable = parsed.filter((criterion) => criterion.meaningful);
    const criteria = usable.map((criterion) => criterion.data);
    Object.assign(diagnostics, {
      source: 'canvas-assignment-api',
      rubricSelector: 'assignment.rubric',
      criterionSelector: 'assignment.rubric',
      criterionCandidateCount: rubric.length,
      parsedCriterionCount: criteria.length,
      ratingCount: usable.reduce((sum, criterion) => sum + criterion.data.ratings.length, 0),
      malformedCriterionCount: parsed.filter((criterion) => criterion.malformed).length,
      missingRatingCount: usable.filter((criterion) => criterion.missingRatings).length,
      missingRatingDescriptionCount: usable.reduce((sum, criterion) =>
        sum + criterion.missingRatingDescriptions, 0),
      missingMaximumPointsCount: usable.filter((criterion) => criterion.missingMaximum).length,
      invalidPointCount: usable.reduce((sum, criterion) => sum + criterion.invalidPointCount, 0)
    });
    if (!criteria.length || criteria.every((criterion) =>
      !clean(criterion.name) && !clean(criterion.description))) {
      return null;
    }
    const maximums = criteria.map((criterion) => criterion.maximumPoints);
    const completeMaximums = criteria.length === rubric.length &&
      maximums.every((points) => Number.isFinite(points));
    const totalPoints = completeMaximums
      ? maximums.reduce((sum, points) => sum + points, 0)
      : null;
    diagnostics.totalSource = totalPoints === null ? 'missing' : 'criterion-sum';
    const settings = jsonObject(assignment.rubric_settings); const assignmentDirections = assignmentDirectionsFromApi(assignment, diagnostics);
    return {
      ok: true,
      data: {
        courseId: urlDetails.courseId,
        assignmentId: urlDetails.assignmentId,
        courseName: namesFromPage().courseName,
        assignmentName: preservedString(assignment.name),
        assignmentDirections,
        rubricTitle: settings ? preservedString(settings.title) : null,
        criteria,
        totalPoints,
        sourceUrl: urlDetails.sourceUrl,
        capturedAt: new Date().toISOString()
      },
      diagnostics,
      warnings: warningMessages(diagnostics)
    };
  }

  async function captureAssignmentApi(urlDetails, diagnostics) {
    diagnostics.source = 'canvas-assignment-api';
    diagnostics.rubricSelector = 'assignment.rubric';
    try {
      const endpoint = new URL(
        `/api/v1/courses/${encodeURIComponent(urlDetails.courseId)}` +
        `/assignments/${encodeURIComponent(urlDetails.assignmentId)}`,
        urlDetails.origin
      );
      endpoint.searchParams.append('include[]', 'rubric');
      const response = await fetch(endpoint, {
        method: 'GET',
        mode: 'same-origin',
        credentials: 'same-origin',
        redirect: 'error',
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) return null;
      const assignment = await response.json();
      const rubricResult = normalizeApiAssignment(assignment, urlDetails, diagnostics);
      if (rubricResult) return rubricResult;
      const assignmentObject = jsonObject(assignment);
      if (!assignmentObject) return null;
      const assignmentDirections = assignmentDirectionsFromApi(assignmentObject, diagnostics);
      return directionsOnlyResult(
        urlDetails,
        preservedString(assignmentObject.name),
        assignmentDirections,
        diagnostics
      );
    } catch {
      return null;
    }
  }

  function namesFromPage() {
    const courseName = clean(
      document.querySelector('meta[name="canvas-course-name"]')?.content ||
      text(document, [
        '#crumb_course',
        '#course_name',
        '.ic-app-crumbs a[href*="/courses/"]',
        '[data-testid="course-name"]',
        '[data-testid="speedgrader-course-name"]',
        '.course-title'
      ])
    );
    const assignmentName = clean(
      document.querySelector('meta[name="canvas-assignment-name"]')?.content ||
      text(document, [
        '#assignment_show h1',
        '#assignment_show .title',
        '#assignment_name',
        '.assignment_name',
        '[data-testid="assignment-name"]',
        '[data-testid="speedgrader-assignment-name"]',
        'h1.assignment-title',
        'main h1'
      ])
    );
    return { courseName: courseName || null, assignmentName: assignmentName || null };
  }

  function parseRating(node, index, criterionId) {
    const name = text(node, [
      '.rating_description',
      '.rating-title',
      '.rating_name',
      '[data-testid="rating-name"]',
      '[data-testid="rating-title"]',
      '[data-testid="rubric-rating-name"]',
      '[role="heading"]',
      'h4',
      'h3'
    ]);
    const description = text(node, [
      '.rating_long_description',
      '.long_description',
      '.rating-long-description',
      '.rating-description-long',
      '[data-testid="rating-long-description"]',
      '[data-testid="rubric-rating-description"]',
      '[data-testid="rating-description"]',
      '[data-testid="rating-details"]'
    ]);
    const parsedPoints = pointsFrom(node, [
      '.points',
      '.rating_points',
      '.rating-points',
      '.point_value',
      '[data-testid="rating-points"]',
      '[data-testid="rubric-rating-points"]',
      '[data-points]'
    ], ['data-points', 'data-value']);
    const data = {
      id: stableId(node, 'rating', `${criterionId}-rating-${index + 1}`),
      name: name || null,
      description: description || null,
      points: parsedPoints.value
    };
    return {
      data,
      meaningful: Boolean(data.name || data.description || data.points !== null),
      missingDescription: !data.description,
      invalidPoint: parsedPoints.invalid
    };
  }

  function criterionText(node) {
    return {
      name: text(node, [
        '.criterion_description',
        '.description .name',
        '.criterion-title',
        '.criterion_name',
        '[data-testid="criterion-name"]',
        '[data-testid="criterion-title"]',
        '[data-testid="rubric-criterion-name"]',
        'th .description',
        '[role="rowheader"] [role="heading"]',
        '[role="rowheader"] h3',
        '[role="rowheader"] h4'
      ]),
      description: text(node, [
        '.criterion_long_description',
        '.long_description',
        '.criterion-long-description',
        '.criterion-description-long',
        '.description_details',
        '[data-testid="criterion-long-description"]',
        '[data-testid="rubric-criterion-description"]',
        '[data-testid="criterion-description"]',
        '[data-testid="criterion-details"]'
      ])
    };
  }

  function criterionRatings(node, criterionId) {
    const matches = uniqueMatches(node, RATING_SELECTORS);
    const candidates = matches.nodes.filter((candidate) => !isExplicitlyHidden(candidate));
    return outermost(candidates).map((rating, index) =>
      parseRating(rating, index, criterionId)
    );
  }

  function criterionMaximum(node, ratings) {
    const explicit = pointsFrom(node, [
      '.criterion_points',
      '.criterion-points',
      '.points_possible',
      '.points-possible',
      '[data-testid="criterion-points"]',
      '[data-testid="criterion-points-possible"]',
      '[data-testid="rubric-criterion-points"]',
      'td.points_possible',
      'td.criterion_points'
    ], ['data-points-possible', 'data-max-points']);
    const ratingPoints = ratings.map((rating) => rating.points).filter(Number.isFinite);
    return {
      explicit,
      value: explicit.value ?? (ratingPoints.length ? Math.max(...ratingPoints) : null)
    };
  }

  function parseCriterion(node, index) {
    const criterionId = stableId(node, 'criterion', `criterion-${index + 1}`);
    const criterionCopy = criterionText(node);
    const parsedRatings = criterionRatings(node, criterionId);
    const ratings = parsedRatings.filter((rating) => rating.meaningful).map((rating) => rating.data);
    const maximum = criterionMaximum(node, ratings);
    const data = {
      id: criterionId,
      name: criterionCopy.name || null,
      description: criterionCopy.description || null,
      maximumPoints: maximum.value,
      ratings
    };
    return {
      data,
      meaningful: Boolean(data.name || data.description || data.ratings.length),
      malformed: !data.name && !data.description,
      missingRatings: data.ratings.length === 0,
      missingMaximum: maximum.explicit.value === null,
      missingRatingDescriptions: parsedRatings.filter((rating) =>
        rating.meaningful && rating.missingDescription
      ).length,
      invalidPointCount: Number(maximum.explicit.invalid) + parsedRatings.filter((rating) =>
        rating.invalidPoint
      ).length
    };
  }

  function warningMessages(diagnostics) {
    const warnings = [];
    if (diagnostics.malformedCriterionCount) {
      warnings.push(`${diagnostics.malformedCriterionCount} criterion candidate(s) lacked readable criterion text.`);
    }
    if (diagnostics.missingRatingCount) {
      warnings.push(`${diagnostics.missingRatingCount} criterion/criteria had no readable ratings.`);
    }
    if (diagnostics.missingRatingDescriptionCount) {
      warnings.push(`${diagnostics.missingRatingDescriptionCount} rating(s) lacked descriptor text.`);
    }
    if (diagnostics.missingMaximumPointsCount) {
      warnings.push(`${diagnostics.missingMaximumPointsCount} criterion/criteria lacked explicit maximum points.`);
    }
    if (diagnostics.invalidPointCount) {
      warnings.push(`${diagnostics.invalidPointCount} invalid point value(s) were ignored.`);
    }
    return warnings;
  }

  function locateRubric() {
    for (const selector of RUBRIC_SELECTORS) {
      let matches = [];
      try {
        matches = [...document.querySelectorAll(selector)];
      } catch {
        continue;
      }
      const node = matches.find((candidate) => !isExplicitlyHidden(candidate));
      if (node) return { node, selector };
    }
    return { node: null, selector: null };
  }

  function createDiagnostics(source = 'canvas-dom') {
    return {
      source,
      rubricSelector: null,
      criterionSelector: null,
      criterionCandidateCount: 0,
      parsedCriterionCount: 0,
      ratingCount: 0,
      malformedCriterionCount: 0,
      missingRatingCount: 0,
      missingRatingDescriptionCount: 0,
      missingMaximumPointsCount: 0,
      invalidPointCount: 0,
      assignmentDirectionsCaptured: false,
      initialPostCount: 0,
      replyCount: 0,
      threadEntryCount: 0,
      ownEntryCount: 0,
      threadTruncated: false,
      totalSource: 'missing'
    };
  }

  function failure(error, diagnostics) {
    return { ok: false, error, diagnostics };
  }

  function readCriteria(rubric, diagnostics) {
    const matches = uniqueMatches(rubric, CRITERION_SELECTORS);
    const candidates = matches.nodes.filter((node) => !isExplicitlyHidden(node));
    const parsed = outermost(candidates).map(parseCriterion);
    const usable = parsed.filter((criterion) => criterion.meaningful);
    const criteria = usable.map((criterion) => criterion.data);
    Object.assign(diagnostics, {
      criterionSelector: matches.matchedSelectors.join(', ') || null,
      criterionCandidateCount: candidates.length,
      parsedCriterionCount: criteria.length,
      ratingCount: usable.reduce((sum, criterion) => sum + criterion.data.ratings.length, 0),
      malformedCriterionCount: parsed.filter((criterion) => criterion.malformed).length,
      missingRatingCount: usable.filter((criterion) => criterion.missingRatings).length,
      missingRatingDescriptionCount: usable.reduce((sum, criterion) =>
        sum + criterion.missingRatingDescriptions, 0),
      missingMaximumPointsCount: usable.filter((criterion) => criterion.missingMaximum).length,
      invalidPointCount: usable.reduce((sum, criterion) => sum + criterion.invalidPointCount, 0)
    });
    return criteria;
  }

  function readTotal(rubric, criteria, diagnostics) {
    const explicit = pointsFrom(rubric, [
      '#rubric_total',
      '.rubric_total',
      '.total_points',
      '.rubric-total',
      '[data-testid="rubric-total"]',
      '[data-testid="rubric-total-points"]'
    ], ['data-total-points']);
    if (explicit.invalid) diagnostics.invalidPointCount += 1;
    if (explicit.value !== null) {
      diagnostics.totalSource = 'explicit';
      return explicit.value;
    }
    const maximums = criteria.map((criterion) => criterion.maximumPoints).filter(Number.isFinite);
    if (maximums.length === criteria.length) {
      diagnostics.totalSource = 'criterion-sum';
      return maximums.reduce((sum, value) => sum + value, 0);
    }
    return null;
  }

  function successfulCapture(rubric, criteria, diagnostics) {
    const urlDetails = safeUrlDetails(location.href);
    const rubricTitle = text(rubric, [
      '.rubric_title',
      '.rubric-title',
      '[data-testid="rubric-title"]',
      'caption',
      '[role="heading"]'
    ]);
    const assignmentDirections = assignmentDirectionsFromPage();
    diagnostics.assignmentDirectionsCaptured = Boolean(assignmentDirections);
    return {
      ok: true,
      data: {
        courseId: urlDetails.courseId,
        assignmentId: urlDetails.assignmentId,
        ...namesFromPage(),
        assignmentDirections,
        rubricTitle: rubricTitle || null,
        criteria,
        totalPoints: readTotal(rubric, criteria, diagnostics),
        sourceUrl: urlDetails.sourceUrl,
        capturedAt: new Date().toISOString()
      },
      diagnostics,
      warnings: warningMessages(diagnostics)
    };
  }

  function captureRubric(diagnostics) {
    const located = locateRubric();
    diagnostics.rubricSelector = located.selector;
    if (!located.node) {
      return failure(
        'No readable rubric was found. Open or expand the assignment rubric and try again.',
        diagnostics
      );
    }
    const criteria = readCriteria(located.node, diagnostics);
    if (!criteria.length) {
      return failure('A rubric container was found, but it had no readable criteria.', diagnostics);
    }
    if (criteria.every((criterion) => !criterion.name && !criterion.description)) {
      return failure('Rubric criteria were missing readable names or descriptions.', diagnostics);
    }
    return successfulCapture(located.node, criteria, diagnostics);
  }

  async function captureFallback(urlDetails, domDiagnostics) {
    if (urlDetails.courseId && urlDetails.assignmentId && urlDetails.origin) {
      const apiDiagnostics = createDiagnostics('canvas-assignment-api');
      try {
        const apiResult = await captureAssignmentApi(urlDetails, apiDiagnostics);
        if (apiResult?.ok) return apiResult;
      } catch {
        // Do not surface response details from authenticated assignment requests.
      }
      const directionsResult = directionsOnlyResult(
        urlDetails,
        namesFromPage().assignmentName,
        assignmentDirectionsFromPage(),
        domDiagnostics
      );
      if (directionsResult) return directionsResult;
      return failure(
        'Could not find readable criteria in the visible rubric or authenticated assignment data.',
        apiDiagnostics
      );
    }
    return failure(
      'Could not find a readable visible rubric, and authenticated assignment data was unavailable for this page.',
      domDiagnostics
    );
  }

  const MAX_ENTRY_LENGTH = 6000;
  // A whole-section thread is easily hundreds of entries. This ceiling only guards
  // against a pathological response; it must never be small enough to truncate a
  // normal class discussion, or a student's own entries can be silently dropped.
  const MAX_TRAVERSED_ENTRIES = 5000;
  const MAX_OWN_ENTRIES = 60;

  // Current Canvas builds put the selected student in the query string
  // (?student_id=123); older builds put it in the URL fragment as JSON. Support both.
  function speedGraderStudentId() {
    try {
      const fromQuery = new URLSearchParams(location.search || '').get('student_id');
      if (fromQuery && fromQuery.trim()) return fromQuery.trim();
    } catch {
      // Fall through to the fragment form.
    }
    const raw = (location.hash || '').replace(/^#/, '');
    if (!raw) return null;
    let decoded = raw;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      decoded = raw;
    }
    try {
      const parsed = JSON.parse(decoded);
      const value = jsonObject(parsed)?.student_id ?? jsonObject(parsed)?.studentId;
      if (value !== null && value !== undefined && String(value).trim()) return String(value).trim();
    } catch {
      // Older SpeedGrader builds use a non-JSON fragment.
    }
    const match = decoded.match(/student_id["'\s:=]+(\d+)/i);
    return match ? match[1] : null;
  }

  async function fetchCanvasJson(endpoint) {
    const response = await fetch(endpoint, {
      method: 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      redirect: 'error',
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) return null;
    return response.json();
  }

  async function fetchDiscussionTopicId(urlDetails) {
    const endpoint = new URL(
      `/api/v1/courses/${encodeURIComponent(urlDetails.courseId)}` +
      `/assignments/${encodeURIComponent(urlDetails.assignmentId)}`,
      urlDetails.origin
    );
    const assignment = jsonObject(await fetchCanvasJson(endpoint));
    if (!assignment) {
      return { topicId: null, assignmentName: null, assignmentDirections: null, dueAt: null };
    }
    const topic = jsonObject(assignment.discussion_topic);
    return {
      topicId: topic ? jsonId(topic.id, null) : null,
      assignmentName: preservedString(assignment.name),
      assignmentDirections: boundedPlainText(assignment.description),
      // Drives the deterministic timeliness check; lock_at is the fallback when a
      // discussion has no explicit due date.
      dueAt: preservedString(assignment.due_at)
        || preservedString(topic?.lock_at)
        || preservedString(assignment.lock_at)
    };
  }

  /** Flattens the nested discussion view into one list, recording each entry's parent. */
  function flattenEntries(entries, parentId, collected) {
    if (!Array.isArray(entries)) return collected;
    for (const value of entries) {
      if (collected.length >= MAX_TRAVERSED_ENTRIES) {
        collected.truncated = true;
        return collected;
      }
      const entry = jsonObject(value);
      if (!entry) continue;
      const id = jsonId(entry.id, null);
      if (id && !entry.deleted) {
        collected.push({
          id,
          parentId: parentId ?? jsonId(entry.parent_id, null),
          userId: jsonId(entry.user_id, null),
          createdAt: preservedString(entry.created_at),
          message: htmlToPlainText(entry.message)
        });
      }
      // Recurse even when this entry was skipped, so nested replies are not lost.
      flattenEntries(entry.replies, id, collected);
    }
    return collected;
  }

  /** Canvas may split a topic between the rendered view and later entries. */
  function collectThreadEntries(view) {
    const collected = [];
    flattenEntries(view.view, null, collected);
    flattenEntries(view.new_entries, null, collected);
    const seen = new Set();
    const unique = collected.filter((entry) => {
      if (seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    });
    unique.truncated = collected.truncated === true;
    return unique;
  }

  /**
   * Assigns stable pseudonymous labels to every author except the graded student,
   * so reply context never carries another student's real name off the page.
   */
  function peerLabels(entries, studentId) {
    const labels = new Map();
    let next = 1;
    for (const entry of entries) {
      const author = String(entry.userId ?? '').trim();
      if (!author || author === studentId || labels.has(author)) continue;
      labels.set(author, `Peer ${next}`);
      next += 1;
    }
    return labels;
  }

  function clipEntry(value) {
    if (!value) return null;
    return value.length > MAX_ENTRY_LENGTH ? `${value.slice(0, MAX_ENTRY_LENGTH)} [truncated]` : value;
  }

  function buildSubmission(entries, studentId) {
    const target = String(studentId).trim();
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const labels = peerLabels(entries, target);
    const own = entries
      .filter((entry) => String(entry.userId ?? '').trim() === target && entry.message)
      .slice(0, MAX_OWN_ENTRIES);
    const initialPosts = [];
    const replies = [];
    for (const entry of own) {
      // Classify on whether the entry itself has a parent. Looking the parent up
      // first would misfile a reply as an initial post when the parent is missing.
      if (!entry.parentId) {
        initialPosts.push({ text: clipEntry(entry.message), createdAt: entry.createdAt });
        continue;
      }
      const parent = byId.get(entry.parentId) ?? null;
      const parentAuthor = parent ? String(parent.userId ?? '').trim() : '';
      replies.push({
        text: clipEntry(entry.message),
        createdAt: entry.createdAt,
        replyingTo: !parent
          ? 'a peer'
          : parentAuthor === target
            ? 'their own earlier post'
            : (labels.get(parentAuthor) || 'a peer'),
        parentExcerpt: parent ? clipEntry(parent.message)?.slice(0, 400) ?? null : null
      });
    }
    return { initialPosts, replies, ownEntryCount: own.length };
  }

  async function captureDiscussionSubmission(urlDetails, studentId, diagnostics) {
    const topic = await fetchDiscussionTopicId(urlDetails);
    if (!topic.topicId) {
      return failure('This assignment is not a graded discussion, so no response or replies were captured.', diagnostics);
    }
    const endpoint = new URL(
      `/api/v1/courses/${encodeURIComponent(urlDetails.courseId)}` +
      `/discussion_topics/${encodeURIComponent(topic.topicId)}/view`,
      urlDetails.origin
    );
    const view = jsonObject(await fetchCanvasJson(endpoint));
    if (!view) {
      return failure('Canvas did not return the discussion thread. Your account may lack permission to read full discussion data.', diagnostics);
    }
    const entries = collectThreadEntries(view);
    if (!entries.length) {
      return failure('The discussion thread returned no readable entries.', diagnostics);
    }
    const submission = buildSubmission(entries, studentId);
    diagnostics.threadTruncated = entries.truncated === true;
    if (!submission.initialPosts.length && !submission.replies.length) {
      return failure(
        `No entries by this student were found among the ${entries.length} entries Canvas returned for this topic. ` +
        'Confirm the correct student is selected in SpeedGrader.',
        diagnostics
      );
    }
    diagnostics.assignmentDirectionsCaptured = Boolean(topic.assignmentDirections);
    diagnostics.initialPostCount = submission.initialPosts.length;
    diagnostics.replyCount = submission.replies.length;
    diagnostics.threadEntryCount = entries.length;
    diagnostics.ownEntryCount = submission.ownEntryCount;
    return {
      ok: true,
      captureType: 'discussion-submission',
      data: {
        courseId: urlDetails.courseId,
        assignmentId: urlDetails.assignmentId,
        courseName: namesFromPage().courseName,
        assignmentName: topic.assignmentName || namesFromPage().assignmentName,
        assignmentDirections: topic.assignmentDirections,
        dueAt: topic.dueAt,
        submission,
        sourceUrl: urlDetails.sourceUrl,
        capturedAt: new Date().toISOString()
      },
      diagnostics
    };
  }

  /**
   * Builds the payload the local rubric importer expects, so a SpeedGrader capture
   * can carry the rubric alongside the discussion submission. A discussion's own
   * page has no rubric, so SpeedGrader is the only place to read it.
   */
  function rubricImportPayload(rubricResult, assignmentName) {
    if (!rubricResult?.ok || !Array.isArray(rubricResult.data?.criteria)) return null;
    return {
      courseId: rubricResult.data.courseId,
      assignmentId: rubricResult.data.assignmentId,
      courseName: rubricResult.data.courseName ?? null,
      assignmentName: assignmentName || rubricResult.data.assignmentName || null,
      assignmentDirections: rubricResult.data.assignmentDirections ?? null,
      rubricTitle: rubricResult.data.rubricTitle ?? null,
      criteria: rubricResult.data.criteria,
      totalPoints: rubricResult.data.totalPoints ?? null,
      sourceUrl: rubricResult.data.sourceUrl ?? null,
      capturedAt: rubricResult.data.capturedAt ?? new Date().toISOString()
    };
  }

  function mergeRubricDiagnostics(target, source) {
    if (!source) return target;
    target.parsedCriterionCount = source.parsedCriterionCount;
    target.ratingCount = source.ratingCount;
    target.malformedCriterionCount = source.malformedCriterionCount;
    target.missingRatingCount = source.missingRatingCount;
    target.missingRatingDescriptionCount = source.missingRatingDescriptionCount;
    target.missingMaximumPointsCount = source.missingMaximumPointsCount;
    target.invalidPointCount = source.invalidPointCount;
    target.rubricSelector = source.rubricSelector;
    target.totalSource = source.totalSource;
    return target;
  }

  async function captureSpeedGraderDiscussion(urlDetails, studentId, rubricResult, includeRubric) {
    const diagnostics = createDiagnostics('canvas-discussion-api');
    let discussionResult;
    try {
      discussionResult = await captureDiscussionSubmission(urlDetails, studentId, diagnostics);
    } catch {
      discussionResult = failure('The discussion thread could not be read from this page.', diagnostics);
    }
    if (!discussionResult?.ok) {
      // Keep a readable rubric usable, but say why no submission was staged.
      if (rubricResult?.ok) {
        rubricResult.discussionNote = discussionResult?.error
          || 'No discussion response or replies were captured.';
        return rubricResult;
      }
      return discussionResult;
    }
    const assignmentName = discussionResult.data.assignmentName;
    discussionResult.data.rubricImport = includeRubric
      ? rubricImportPayload(rubricResult, assignmentName)
      : null;
    if (includeRubric && !discussionResult.data.rubricImport) {
      discussionResult.rubricNote = 'No readable rubric was found on this page. Open the rubric in SpeedGrader and capture again if you still need it.';
    }
    mergeRubricDiagnostics(discussionResult.diagnostics, rubricResult?.ok ? rubricResult.diagnostics : null);
    if (!discussionResult.data.assignmentDirections && rubricResult?.ok) {
      discussionResult.data.assignmentDirections = rubricResult.data.assignmentDirections ?? null;
    }
    discussionResult.diagnostics.assignmentDirectionsCaptured =
      Boolean(discussionResult.data.assignmentDirections);
    return discussionResult;
  }

  function normalizeMode(value) {
    return value === 'rubric' || value === 'discussion' ? value : 'both';
  }

  /** True when SpeedGrader is hiding the student id behind anonymous grading. */
  function speedGraderIsAnonymous() {
    try {
      return Boolean(new URLSearchParams(location.search || '').get('anonymous_id'));
    } catch {
      return false;
    }
  }

  function missingStudentError() {
    return speedGraderIsAnonymous()
      ? 'SpeedGrader is in anonymous grading mode, so Canvas does not expose which student is selected. Turn off anonymous grading for this assignment to capture discussion entries.'
      : "Open a student's SpeedGrader page for a graded discussion before capturing discussion entries.";
  }

  async function capture(requestedMode) {
    const mode = normalizeMode(requestedMode);
    const urlDetails = safeUrlDetails(location.href);
    const studentId = speedGraderStudentId();

    // Discussion-only skips the rubric entirely, so repeat captures across a section
    // never re-send or re-version the rubric.
    if (mode === 'discussion') {
      const discussionDiagnostics = createDiagnostics('canvas-discussion-api');
      if (!studentId || !urlDetails.courseId || !urlDetails.assignmentId || !urlDetails.origin) {
        return failure(missingStudentError(), discussionDiagnostics);
      }
      return captureSpeedGraderDiscussion(urlDetails, studentId, null, false);
    }

    const domDiagnostics = createDiagnostics();
    let domResult;
    try {
      domResult = captureRubric(domDiagnostics);
    } catch {
      domResult = failure('Could not read the visible rubric.', domDiagnostics);
    }
    if (domResult.ok) {
      if (!domResult.data.assignmentDirections && urlDetails.courseId && urlDetails.assignmentId && urlDetails.origin) {
        const apiDiagnostics = createDiagnostics('canvas-assignment-api');
        try {
          const apiResult = await captureAssignmentApi(urlDetails, apiDiagnostics);
          if (apiResult?.ok && apiResult.data.assignmentDirections) {
            domResult.data.assignmentDirections = apiResult.data.assignmentDirections;
            domResult.diagnostics.assignmentDirectionsCaptured = true;
          }
        } catch {
          // The readable DOM rubric remains usable when optional direction retrieval fails.
        }
      }
    }
    // On a SpeedGrader page the selected student's discussion entries are also
    // available, and SpeedGrader is the only place a discussion rubric is rendered.
    if (mode === 'both' && studentId && urlDetails.courseId && urlDetails.assignmentId && urlDetails.origin) {
      return captureSpeedGraderDiscussion(urlDetails, studentId, domResult.ok ? domResult : null, true);
    }
    if (domResult.ok) return domResult;
    return captureFallback(urlDetails, domDiagnostics);
  }

  globalThis.captureCanvasRubric = capture;
  globalThis.canvasCaptureHelpers = Object.freeze({ safeUrlDetails, speedGraderStudentId, speedGraderIsAnonymous, missingStudentError, fetchDiscussionTopicId, jsonObject, jsonId });
})();
