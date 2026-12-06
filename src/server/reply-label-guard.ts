// Deterministic check for discussion comments that name a reply by a peer label or
// by its position ("Peer 1", "your second reply") instead of its topic. The local
// model does this in some runs despite the prompt. It flags the criterion for
// professor review and never edits the student comment.
import { MAX_REVIEW_NOTE_LENGTH } from "../shared/grading-limits.js";
import type { GradeCriterionResult } from "../shared/types.js";

/** Appended to the professor-only note of a flagged criterion. */
export const REPLY_LABEL_REVIEW_SENTENCE = "This comment names a reply by number or order instead of its topic, so rename it by topic before posting.";

const REPLY_LABEL_PATTERN = new RegExp([
  "\\b(?:peer|reply|response|classmate)\\s*#?\\d+\\b",
  "\\b(?:first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\\s+(?:reply|replies|response|peer|classmate)\\b"
].join("|"), "i");

export interface ReplyLabelGuardResult {
  results: GradeCriterionResult[];
  flaggedCount: number;
}

/** True when a comment names a reply or classmate by number or position. */
export function mentionsReplyLabel(comment: string): boolean {
  return REPLY_LABEL_PATTERN.test(comment);
}

function withReviewSentence(note: string): string {
  const existing = note.trim();
  if (existing.includes(REPLY_LABEL_REVIEW_SENTENCE)) return existing;
  if (!existing) return REPLY_LABEL_REVIEW_SENTENCE;
  const room = MAX_REVIEW_NOTE_LENGTH - REPLY_LABEL_REVIEW_SENTENCE.length - 1;
  return `${existing.slice(0, room).trimEnd()} ${REPLY_LABEL_REVIEW_SENTENCE}`;
}

/** Flags every criterion whose student comment names a reply by label; only reviewRequired and reviewNote change. */
export function applyReplyLabelGuard(results: GradeCriterionResult[]): ReplyLabelGuardResult {
  let flaggedCount = 0;
  const guarded = results.map((result: GradeCriterionResult): GradeCriterionResult => {
    if (!mentionsReplyLabel(result.explanation)) return result;
    flaggedCount += 1;
    return { ...result, reviewRequired: true, reviewNote: withReviewSentence(result.reviewNote) };
  });
  return { results: guarded, flaggedCount };
}
