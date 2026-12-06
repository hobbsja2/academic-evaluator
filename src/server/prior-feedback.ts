import type { GradingBackend, PriorFeedbackRunLabel } from "../shared/types.js";
import { config } from "./config.js";
import { getDatabase } from "./db.js";
import { writeStructuredLog } from "./logger.js";

export interface PriorFeedbackBlock {
  text: string;
  runCount: number;
  truncated: boolean;
  /** The runs in `text`, newest first. */
  runs: PriorFeedbackRunLabel[];
}

export interface PriorFeedbackInput {
  courseId: string;
  pseudonym: string;
  backend: GradingBackend;
}

type PriorRun = {
  id: string;
  createdAt: string;
  assignmentTitle: string | null;
};

type PriorCriterion = {
  runId: string;
  criterionName: string | null;
  approvedRating: string;
  approvedPoints: number;
  approvedExplanation: string;
};

// Floor for one criterion's explanation, so a run with many criteria still says something.
const MINIMUM_EXPLANATION_CHARS = 80;

function budgetFor(backend: GradingBackend): number {
  return backend === "claude"
    ? config.priorFeedbackMaxChars * config.priorFeedbackClaudeFactor
    : config.priorFeedbackMaxChars;
}

function labelFor(run: PriorRun): PriorFeedbackRunLabel {
  return { assignmentTitle: run.assignmentTitle ?? "Untitled assignment", gradedOn: run.createdAt.slice(0, 10) };
}

function formatRun(run: PriorRun, criteria: PriorCriterion[], perCriterionChars: number): string {
  const { assignmentTitle, gradedOn } = labelFor(run);
  const header = `Assignment "${assignmentTitle}" (graded ${gradedOn}):`;
  const lines = criteria.map((criterion) => {
    const name = criterion.criterionName ?? "Unnamed criterion";
    const explanation = criterion.approvedExplanation.trim().slice(0, perCriterionChars);
    return `- ${name}: ${criterion.approvedRating} (${criterion.approvedPoints} pts) — ${explanation}`;
  });
  return [header, ...lines].join("\n");
}

/**
 * Newest non-final runs for this student in this course, on any assignment.
 * Drafts of the assignment being graded are included; runs saved as final papers
 * are not. The run being graded is saved after the model call, so it never sees itself.
 */
async function fetchRuns(courseId: string, pseudonym: string): Promise<PriorRun[]> {
  const database = getDatabase();
  if (!database) return [];
  const runs = await database.query(`SELECT gr.id, gr.created_at::text AS "createdAt",
      a.title AS "assignmentTitle"
    FROM grading_runs gr JOIN students s ON s.id = gr.student_id
    JOIN assignments a ON a.id = gr.assignment_id
    WHERE gr.course_id = $1 AND s.pseudonym = $2 AND gr.is_final = false
    ORDER BY gr.created_at DESC LIMIT $3`,
  [courseId, pseudonym, config.priorFeedbackRunLimit]);
  return runs.rows as PriorRun[];
}

async function fetchCriteria(runIds: string[]): Promise<Map<string, PriorCriterion[]>> {
  const database = getDatabase();
  const grouped = new Map<string, PriorCriterion[]>();
  if (!database) return grouped;
  const rows = await database.query(`SELECT cr.grading_run_id AS "runId", rc.name AS "criterionName",
      cr.approved_rating AS "approvedRating", cr.approved_points::float8 AS "approvedPoints",
      cr.approved_explanation AS "approvedExplanation"
    FROM criterion_results cr JOIN rubric_criteria rc ON rc.id = cr.criterion_id
    WHERE cr.grading_run_id = ANY($1::uuid[]) ORDER BY rc.position`, [runIds]);
  for (const row of rows.rows as PriorCriterion[]) {
    const existing = grouped.get(row.runId);
    if (existing) existing.push(row);
    else grouped.set(row.runId, [row]);
  }
  return grouped;
}

/**
 * Formats a run so it fits within `share` characters, cutting each criterion's
 * explanation evenly. Never cuts below MINIMUM_EXPLANATION_CHARS.
 */
function fitRun(run: PriorRun, criteria: PriorCriterion[], share: number): string {
  const fullLength = Math.max(...criteria.map((criterion) => criterion.approvedExplanation.trim().length));
  const fixedLength = formatRun(run, criteria, 0).length;
  const available = Math.floor((share - fixedLength) / criteria.length);
  const perCriterionChars = Math.min(fullLength, Math.max(MINIMUM_EXPLANATION_CHARS, available));
  return formatRun(run, criteria, perCriterionChars);
}

/**
 * Assembles the prompt block newest run first. The budget is split evenly across
 * the runs that have criteria, so older feedback is represented as fully as the
 * newest. A run is dropped only if even its minimum-length form would overflow.
 */
function assemble(runs: PriorRun[], criteriaByRun: Map<string, PriorCriterion[]>, budget: number): PriorFeedbackBlock {
  const gradedRuns = runs.filter((run) => (criteriaByRun.get(run.id) ?? []).length > 0);
  const separatorChars = 2 * Math.max(0, gradedRuns.length - 1);
  const share = Math.floor((budget - separatorChars) / Math.max(1, gradedRuns.length));
  const sections: string[] = [];
  const usedRuns: PriorFeedbackRunLabel[] = [];
  let used = 0;
  let truncated = false;
  for (const run of gradedRuns) {
    const section = fitRun(run, criteriaByRun.get(run.id) ?? [], share);
    if (sections.length > 0 && used + section.length > budget) {
      truncated = true;
      break;
    }
    sections.push(section);
    usedRuns.push(labelFor(run));
    used += section.length + 2;
  }
  return { text: sections.join("\n\n").trim(), runCount: usedRuns.length, truncated, runs: usedRuns };
}

/**
 * Loads the grader's own previously saved feedback for this student in this
 * course, including drafts of the assignment being graded and excluding runs
 * saved as final papers. Called only for Final paper grading. Returns null
 * whenever there is nothing to inject, including when the budget is zero, the
 * database is absent, or a query fails — grading must never fail because prior
 * feedback is unavailable.
 */
export async function loadPriorFeedback(input: PriorFeedbackInput): Promise<PriorFeedbackBlock | null> {
  const budget = budgetFor(input.backend);
  if (budget <= 0) return null;
  if (!getDatabase()) return null;
  try {
    const runs = await fetchRuns(input.courseId, input.pseudonym);
    if (!runs.length) return null;
    const criteriaByRun = await fetchCriteria(runs.map((run) => run.id));
    const block = assemble(runs, criteriaByRun, budget);
    if (!block.text || !block.runCount) return null;
    return block;
  } catch (error) {
    writeStructuredLog("info", "prior_feedback_unavailable", {
      pseudonym: input.pseudonym,
      errorType: error instanceof Error ? error.name : "UnknownError"
    });
    return null;
  }
}
