const captureButton = document.querySelector('#capture');
const activeCourseElement = document.querySelector('#active-course');
const statusElement = document.querySelector('#status');
const summaryElement = document.querySelector('#summary');
const captureCountsElement = document.querySelector('#capture-counts');
const completenessElement = document.querySelector('#completeness');
const mediaReportElement = document.querySelector('#media-report');
const mediaReportText = document.querySelector('#media-report-text');
const copyMediaReportButton = document.querySelector('#copy-media-report');
const mediaReportStatus = document.querySelector('#media-report-status');
const studioAccessElement = document.querySelector('#studio-access');
const grantStudioAccessButton = document.querySelector('#grant-studio-access');
const importUrl = 'http://127.0.0.1:8787/api/rubrics/import';
const directionsImportUrl = 'http://127.0.0.1:8787/api/rubrics/directions/import';
const discussionSubmissionUrl = 'http://127.0.0.1:8787/api/discussions/submission';
const activeCourseUrl = 'http://127.0.0.1:8787/api/courses/active';
let activeCourse = null;
// Optional origins the last Studio capture needs; only ever ones declared in the manifest.
let pendingStudioOrigins = [];
const COPY_LABEL_RESET_MS = 1500;
// Matches the press-flash animation length in popup.html.
const FLASH_DURATION_MS = 240;
const PRESSABLE_SELECTOR = 'button, input[type="button"], input[type="submit"], [role="button"]';
const COPY_REPORT_LABEL = copyMediaReportButton.textContent;
const flashTimers = new WeakMap();
let copyLabelTimer = 0;

function isEnabledControl(control) {
  return !control.matches(':disabled') && control.getAttribute('aria-disabled') !== 'true';
}

// Same behaviour as src/client/press-feedback.ts; the popup has no bundler to share it.
function flashControl(control) {
  clearTimeout(flashTimers.get(control));
  control.removeAttribute('data-press-flash');
  void control.offsetWidth;
  control.setAttribute('data-press-flash', '');
  flashTimers.set(control, setTimeout(() => control.removeAttribute('data-press-flash'), FLASH_DURATION_MS));
}

function showCopyResult(copied) {
  copyMediaReportButton.textContent = copied ? 'Copied' : 'Copy failed';
  clearTimeout(copyLabelTimer);
  copyLabelTimer = setTimeout(() => { copyMediaReportButton.textContent = COPY_REPORT_LABEL; }, COPY_LABEL_RESET_MS);
}

function setStatus(message, kind = '') {
  statusElement.textContent = message;
  statusElement.className = kind;
}

const MODE_STORAGE_KEY = 'captureMode';
const MODE_LABELS = {
  both: 'rubric and discussion entries',
  rubric: 'the rubric only',
  discussion: 'discussion entries only',
  video: 'the introduction video'
};
const MODES = new Set(Object.keys(MODE_LABELS));

function selectedMode() {
  const checked = document.querySelector('input[name="capture-mode"]:checked');
  const value = checked?.value;
  return MODES.has(value) ? value : 'both';
}

// Only the chosen mode is remembered. No captured content is ever stored here.
function restoreMode() {
  let stored = null;
  try {
    stored = window.localStorage.getItem(MODE_STORAGE_KEY);
  } catch {
    stored = null;
  }
  if (!MODES.has(stored)) return;
  const option = document.querySelector(`input[name="capture-mode"][value="${stored}"]`);
  if (option) option.checked = true;
}

function persistMode() {
  try {
    window.localStorage.setItem(MODE_STORAGE_KEY, selectedMode());
  } catch {
    // A blocked storage quota must not prevent capturing.
  }
}

function clearSummary() {
  studioAccessElement.hidden = true;
  pendingStudioOrigins = [];
  summaryElement.hidden = true;
  mediaReportElement.hidden = true;
  mediaReportText.value = '';
  mediaReportStatus.textContent = '';
  captureCountsElement.textContent = '';
  completenessElement.textContent = '';
  completenessElement.className = '';
}

function safeCount(value) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function renderSummary(diagnostics) {
  const criteria = safeCount(diagnostics?.parsedCriterionCount);
  const ratings = safeCount(diagnostics?.ratingCount);
  const malformed = safeCount(diagnostics?.malformedCriterionCount);
  const missingRatings = safeCount(diagnostics?.missingRatingCount);
  const missingMaximums = safeCount(diagnostics?.missingMaximumPointsCount);
  const missingDescriptors = safeCount(diagnostics?.missingRatingDescriptionCount);
  const invalidPoints = safeCount(diagnostics?.invalidPointCount);
  const directionsCaptured = diagnostics?.assignmentDirectionsCaptured === true;

  captureCountsElement.textContent = `${criteria} criteria · ${ratings} ratings · assignment directions ${directionsCaptured ? 'captured' : 'not found'}`;
  const warnings = [];
  if (malformed) warnings.push(`${malformed} malformed criteria`);
  if (missingRatings) warnings.push(`${missingRatings} criteria without ratings`);
  if (missingMaximums) warnings.push(`${missingMaximums} criteria without explicit maximum points`);
  if (missingDescriptors) warnings.push(`${missingDescriptors} ratings without descriptor text`);
  if (invalidPoints) warnings.push(`${invalidPoints} invalid point values ignored`);

  if (missingRatings || missingMaximums || missingDescriptors) {
    completenessElement.textContent = `Verification required: ${warnings.join('; ')}.`;
    completenessElement.className = 'warning';
  } else if (warnings.length) {
    completenessElement.textContent = `Review recommended: ${warnings.join('; ')}.`;
    completenessElement.className = 'warning';
  } else {
    completenessElement.textContent = 'No completeness warnings detected.';
    completenessElement.className = 'complete';
  }
  summaryElement.hidden = false;
}

async function jsonResponse(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function courseLabel(course) {
  return `${course.code} · Section ${course.section} · ${course.term}`;
}

async function refreshActiveCourse() {
  let response;
  try {
    response = await fetch(activeCourseUrl, { method: 'GET', cache: 'no-store' });
  } catch {
    activeCourse = null;
    activeCourseElement.textContent = 'Local application unavailable.';
    captureButton.disabled = true;
    throw new Error('Open the local application and select a course before capturing.');
  }
  const payload = await jsonResponse(response).catch(() => null);
  const course = payload?.activeCourse;
  if (!response.ok || !course || typeof course.id !== 'string' ||
      typeof course.code !== 'string' || typeof course.section !== 'string' ||
      typeof course.term !== 'string' || typeof course.token !== 'string') {
    activeCourse = null;
    activeCourseElement.textContent = 'No local course selected.';
    captureButton.disabled = true;
    throw new Error('Select a course in the local application before capturing.');
  }
  activeCourse = course;
  activeCourseElement.textContent = `Saving to: ${courseLabel(course)}`;
  captureButton.disabled = false;
  return course;
}

async function activeCanvasTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https?:/.test(tab.url || '')) {
    throw new Error('Open a Canvas assignment or SpeedGrader page first.');
  }
  return tab;
}

async function captureActiveTab(mode) {
  try {
    const tab = await activeCanvasTab();
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['canvas-rubric-parser.js']
    });
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: async (selectedMode) => globalThis.captureCanvasRubric(selectedMode),
      args: [mode]
    });
    if (!result?.ok) {
      throw new Error(result?.error ||
        'No readable expanded rubric or authenticated assignment rubric was found.');
    }
    return result;
  } catch (error) {
    if (error instanceof Error) throw error;
    throw new Error('Could not read the active page.');
  }
}

async function importRubric(data, selectedCourseToken) {
  try {
    const response = await fetch(importUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, selectedCourseToken })
    });
    const payload = await jsonResponse(response);
    if (!response.ok) {
      const serverError = typeof payload?.error === 'string' ? payload.error.trim() : '';
      throw new Error(serverError || `Import failed (${response.status}).`);
    }
    if (!payload || payload.persisted !== true || !payload.course) {
      throw new Error('The local importer returned an invalid response.');
    }
    return payload;
  } catch (error) {
    if (error instanceof Error) throw error;
    throw new Error('Could not reach the local importer.');
  }
}

async function importDirections(data, selectedCourseToken) {
  try {
    const response = await fetch(directionsImportUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, selectedCourseToken })
    });
    const payload = await jsonResponse(response);
    if (!response.ok || payload?.staged !== true) {
      const serverError = typeof payload?.error === 'string' ? payload.error.trim() : '';
      throw new Error(serverError || `Directions import failed (${response.status}).`);
    }
    return payload;
  } catch (error) {
    if (error instanceof Error) throw error;
    throw new Error('Could not stage assignment directions locally.');
  }
}

async function importDiscussionSubmission(data, selectedCourseToken) {
  try {
    const response = await fetch(discussionSubmissionUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, selectedCourseToken })
    });
    const payload = await jsonResponse(response);
    if (!response.ok || payload?.staged !== true) {
      const serverError = typeof payload?.error === 'string' ? payload.error.trim() : '';
      throw new Error(serverError || `Discussion capture failed (${response.status}).`);
    }
    return payload;
  } catch (error) {
    if (error instanceof Error) throw error;
    throw new Error('Could not stage the discussion submission locally.');
  }
}

function renderDiscussionStaged(payload, diagnostics, rubricPayload, rubricNote) {
  const initialPosts = safeCount(diagnostics?.initialPostCount);
  const replies = safeCount(diagnostics?.replyCount);
  const criteria = safeCount(diagnostics?.parsedCriterionCount);
  const directionsCaptured = diagnostics?.assignmentDirectionsCaptured === true;
  const threadEntries = safeCount(diagnostics?.threadEntryCount);
  captureCountsElement.textContent =
    `${initialPosts} initial post${initialPosts === 1 ? '' : 's'} · ` +
    `${replies} ${replies === 1 ? 'reply' : 'replies'} · ` +
    `${criteria} rubric criteria · ` +
    `${threadEntries} thread entries scanned · ` +
    `assignment directions ${directionsCaptured ? 'captured' : 'not found'}`;
  const warnings = [];
  if (!initialPosts) warnings.push('no initial post was found');
  if (!replies) warnings.push('no peer replies were found');
  if (diagnostics?.threadTruncated === true) {
    warnings.push('the thread was too large to read completely, so entries may be missing');
  }
  if (rubricNote) warnings.push(rubricNote);
  if (warnings.length) {
    completenessElement.textContent = `Verification required: ${warnings.join('; ')}`;
    completenessElement.className = 'warning';
  } else {
    completenessElement.textContent = 'Rubric saved and submission staged. Load it in the local application, then generate suggestions.';
    completenessElement.className = 'complete';
  }
  summaryElement.hidden = false;
  const target = payload?.course ? courseLabel(payload.course) : 'the selected local course';
  const rubricSuffix = rubricPayload?.persisted
    ? ` Rubric saved as version ${rubricPayload.version}.`
    : '';
  setStatus(
    `Discussion submission staged for ${target}. Expires in ${safeCount(payload?.expiresInMinutes) || 30} minutes.${rubricSuffix}`,
    'success'
  );
}

function renderDirectionsStaged(payload, diagnostics) {
  captureCountsElement.textContent = 'Assignment directions captured · rubric pending';
  completenessElement.textContent = 'Within 30 minutes, select Preview Rubric in Canvas, then run Capture and import again.';
  completenessElement.className = 'warning';
  summaryElement.hidden = false;
  const target = payload?.course ? courseLabel(payload.course) : 'the selected local course';
  setStatus(`Directions staged for ${target}.`, 'success');
  if (diagnostics) diagnostics.assignmentDirectionsCaptured = true;
}

function renderImportResult(payload, diagnostics, discussionNote) {
  if (payload.directionsMerged && diagnostics) diagnostics.assignmentDirectionsCaptured = true;
  renderSummary(diagnostics);
  if (discussionNote) {
    completenessElement.textContent = `${completenessElement.textContent} ${discussionNote}`.trim();
    completenessElement.className = 'warning';
  }
  if (payload.persisted) {
    const version = Number.isFinite(payload.version) ? ` as rubric version ${payload.version}` : '';
    const merged = payload.directionsMerged ? ' Staged assignment directions were merged.' : '';
    setStatus(`Saved to ${courseLabel(payload.course)}${version}.${merged}`, 'success');
  }
}

async function captureAndImport() {
  try {
    const selectedCourse = await refreshActiveCourse();
    const result = await captureActiveTab(selectedMode());
    if (result.captureType === 'discussion-submission') {
      setStatus('Staging the discussion response and replies locally…');
      const payload = await importDiscussionSubmission(result.data, selectedCourse.token);
      let rubricPayload = null;
      if (result.data.rubricImport) {
        setStatus('Saving the SpeedGrader rubric…');
        rubricPayload = await importRubric(result.data.rubricImport, selectedCourse.token);
      }
      renderDiscussionStaged(payload, result.diagnostics, rubricPayload, result.rubricNote);
      return;
    }
    if (result.captureType === 'directions-only') {
      setStatus('Staging assignment directions locally…');
      const payload = await importDirections(result.data, selectedCourse.token);
      renderDirectionsStaged(payload, result.diagnostics);
      return;
    }
    setStatus(`Importing rubric into ${courseLabel(selectedCourse)}…`);
    const payload = await importRubric(result.data, selectedCourse.token);
    renderImportResult(payload, result.diagnostics, result.discussionNote);
  } catch (error) {
    if (error instanceof Error) throw error;
    throw new Error('Capture failed.');
  }
}

restoreMode();

for (const option of document.querySelectorAll('input[name="capture-mode"]')) {
  option.addEventListener('change', () => {
    persistMode();
    clearSummary();
    setStatus('');
  });
}

void refreshActiveCourse().catch((error) => {
  setStatus(error instanceof Error ? error.message : 'Select a course in the local application.', 'warning');
});

function showMediaReport(report) {
  if (!report) return;
  mediaReportText.value = report;
  mediaReportStatus.textContent = '';
  mediaReportElement.hidden = false;
}

async function captureIntroVideo() {
  const selectedCourse = await refreshActiveCourse();
  const tab = await activeCanvasTab();
  const outcome = await globalThis.introVideoPopup.run({
    tabId: tab.id,
    courseToken: selectedCourse.token,
    setStatus: (message) => setStatus(message)
  });
  setStatus(outcome.message, outcome.ok ? 'success' : 'error');
  showMediaReport(outcome.report);
  showStudioAccess(outcome);
}

function showStudioAccess(outcome) {
  const declared = chrome.runtime.getManifest().optional_host_permissions || [];
  pendingStudioOrigins = outcome.outcome === 'needs-permission' && Array.isArray(outcome.origins)
    ? outcome.origins.filter((origin) => declared.includes(origin))
    : [];
  studioAccessElement.hidden = pendingStudioOrigins.length === 0;
}

// chrome.permissions.request must be the first await so Chrome still sees the click.
grantStudioAccessButton.addEventListener('click', async () => {
  const origins = pendingStudioOrigins;
  let granted = false;
  try {
    granted = await chrome.permissions.request({ origins });
  } catch (error) {
    setStatus(`Chrome could not ask for Canvas Studio access (${error instanceof Error ? error.name : 'error'}). Use Upload video instead.`, 'error');
    return;
  }
  if (!granted) {
    setStatus('Canvas Studio access was not allowed, so Studio videos cannot be captured. Use Upload video instead.', 'error');
    return;
  }
  studioAccessElement.hidden = true;
  captureButton.disabled = true;
  clearSummary();
  setStatus('Canvas Studio access allowed. Capturing again… If this popup closed, open it again and select Capture and import.');
  try {
    await captureIntroVideo();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Capture failed.', 'error');
  } finally {
    captureButton.disabled = !activeCourse;
  }
});

copyMediaReportButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(mediaReportText.value);
    mediaReportStatus.textContent = 'Report copied.';
    showCopyResult(true);
  } catch {
    mediaReportText.select();
    mediaReportStatus.textContent = 'Select the text and copy it manually.';
    showCopyResult(false);
  }
});

document.addEventListener('click', (event) => {
  const control = event.target instanceof Element ? event.target.closest(PRESSABLE_SELECTOR) : null;
  if (control instanceof HTMLElement && isEnabledControl(control)) flashControl(control);
}, true);

captureButton.addEventListener('click', async () => {
  captureButton.disabled = true;
  clearSummary();
  setStatus(`Reading ${MODE_LABELS[selectedMode()]} from this page…`);
  try {
    if (selectedMode() === 'video') await captureIntroVideo();
    else await captureAndImport();
  } catch (error) {
    setStatus(error instanceof Error ? error.message : 'Capture failed.', 'error');
  } finally {
    captureButton.disabled = !activeCourse;
  }
});
