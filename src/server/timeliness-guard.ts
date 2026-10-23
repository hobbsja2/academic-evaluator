// Deterministic check for discussion comments that claim timeliness when the
// submission's TIMELINESS section says it could not be determined. It flags the
// criterion for professor review and never edits the student comment.
import { MAX_REVIEW_NOTE_LENGTH } from "../shared/grading-limits.js";
import type { GradeCriterionResult } from "../shared/types.js";

/** Appended to the professor-only note of a flagged criterion. */
export const TIMELINESS_REVIEW_SENTENCE = "This comment mentions timeliness, but timeliness could not be determined for this discussion, so confirm it before posting.";

const TIMELINESS_HEADER = "=== TIMELINESS";
const UNDETERMINED_VERDICT = "CANNOT BE DETERMINED";
// Phrases that tell a student their posting was, or was not, on schedule.
// Word-bounded, so "timeline", "later" and "latest" never match.
const TIMELINESS_PATTERN = new RegExp([
  "\\b(?:un)?timel(?:y|iness)\\b",
  "\\bon[\\s-]+time\\b",
  "\\bon\\s+schedule\\b",
  "\\bpunctual(?:ly)?\\b",
  "\\b(?:before|by|ahead\\s+of|after)\\s+the\\s+(?:deadline|due\\s+date|module\\s+(?:end|ends|closes|deadline)|end\\s+of\\s+the\\s+module)\\b",
  "\\bbefore\\s+the\\s+(?:module|discussion)\\s+(?:closes|ended|ends|closed)\\b",
  "\\b(?:met|meets?|missed)\\s+the\\s+deadline\\b",
  "\\b(?:posted|submitted|was|were)\\s+late\\b"
].join("|"), "i");

export interface TimelinessGuardResult {
  results: GradeCriterionResult[];
  undetermined: boolean;
  flaggedCount: number;
}

/** True only when the app-written TIMELINESS section holds an undetermined verdict. */
export function hasUndeterminedTimeliness(submissionText: string): boolean {
  const start = submissionText.indexOf(TIMELINESS_HEADER);
  if (start < 0) return false;
  const end = submissionText.indexOf("\n\n===", start);
  const section = submissionText.slice(start, end < 0 ? undefined : end);
  return section.includes(UNDETERMINED_VERDICT);
}

/** True when a comment says anything about the posting being on time or late. */
export function mentionsTimeliness(comment: string): boolean {
  return TIMELINESS_PATTERN.test(comment);
}

/** Appends the review sentence once, trimming the existing note so the sentence is never cut. */
function withReviewSentence(note: string): string {
  const existing = note.trim();
  if (existing.includes(TIMELINESS_REVIEW_SENTENCE)) return existing;
  if (!existing) return TIMELINESS_REVIEW_SENTENCE;
  const room = MAX_REVIEW_NOTE_LENGTH - TIMELINESS_REVIEW_SENTENCE.length - 1;
  return `${existing.slice(0, room).trimEnd()} ${TIMELINESS_REVIEW_SENTENCE}`;
}

/**
 * When timeliness could not be determined, flags every criterion whose student
 * comment mentions timeliness. Only reviewRequired and reviewNote change.
 */
export function applyTimelinessGuard(submissionText: string, results: GradeCriterionResult[]): TimelinessGuardResult {
  if (!hasUndeterminedTimeliness(submissionText)) return { results, undetermined: false, flaggedCount: 0 };
  let flaggedCount = 0;
  const guarded = results.map((result: GradeCriterionResult): GradeCriterionResult => {
    if (!mentionsTimeliness(result.explanation)) return result;
    flaggedCount += 1;
    return { ...result, reviewRequired: true, reviewNote: withReviewSentence(result.reviewNote) };
  });
  return { results: guarded, undetermined: true, flaggedCount };
}
