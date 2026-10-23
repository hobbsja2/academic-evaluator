// Final paper review: the prompt rule that hands the model earlier saved feedback,
// the output field listing each earlier point and whether the final paper took it
// on board, and the boundary parser for that field. The list is professor-only and
// never becomes part of a Canvas comment.
import { z } from "zod";
import {
  EARLIER_POINT_MAX_CHARS, FEEDBACK_INCORPORATION_MAX_ITEMS, FINAL_PAPER_STUDENT_MESSAGE, INCORPORATION_NOTE_MAX_CHARS,
  INCORPORATION_NOTE_MIN_WORDS, MAX_COMMENT_SENTENCES, MIN_COMMENT_SENTENCES
} from "../shared/grading-limits.js";
import type { FeedbackIncorporationItem, GradingBackend, PriorFeedbackSummary } from "../shared/types.js";
import { HttpError } from "./errors.js";
import type { PriorFeedbackBlock } from "./prior-feedback.js";

const INCORPORATION_STATUSES = ["addressed", "partly_addressed", "not_addressed"] as const;

/** Output schema for the feedbackIncorporation field. Added only to Final paper runs that found earlier feedback. */
export const FEEDBACK_INCORPORATION_FORMAT = {
  type: "array",
  maxItems: FEEDBACK_INCORPORATION_MAX_ITEMS,
  items: {
    type: "object",
    properties: {
      earlierPoint: { type: "string", maxLength: EARLIER_POINT_MAX_CHARS },
      status: { type: "string", enum: [...INCORPORATION_STATUSES] },
      note: { type: "string", maxLength: INCORPORATION_NOTE_MAX_CHARS }
    },
    required: ["earlierPoint", "status", "note"],
    additionalProperties: false
  }
} as const;

/**
 * Extra output tokens allowed when the field is in the schema: 8 items of about
 * 150 tokens each (a 200-char point and a 300-char note at about 4 chars per
 * token, plus field names and JSON punctuation).
 */
export const INCORPORATION_OUTPUT_TOKENS = 1_200;

const boundedText = (maxChars: number): z.ZodType<string> =>
  z.string().trim().min(1).transform((value: string): string => value.slice(0, maxChars));

const hasSubstance = (note: string): boolean =>
  note.split(/\s+/).filter((word: string): boolean => /\w/.test(word)).length >= INCORPORATION_NOTE_MIN_WORDS;

const incorporationItemSchema = z.object({
  earlierPoint: boundedText(EARLIER_POINT_MAX_CHARS),
  status: z.enum(INCORPORATION_STATUSES),
  note: boundedText(INCORPORATION_NOTE_MAX_CHARS).refine(hasSubstance)
});

/**
 * Keeps the valid items of a model or client value, bounded to their caps; anything
 * else becomes []. An item whose note is too short to say anything about the current
 * paper (a bare status word, for example) is dropped.
 */
export function parseFeedbackIncorporation(raw: unknown): FeedbackIncorporationItem[] {
  if (!Array.isArray(raw)) return [];
  const items: FeedbackIncorporationItem[] = [];
  for (const candidate of raw) {
    const parsed = incorporationItemSchema.safeParse(candidate);
    if (parsed.success) items.push(parsed.data);
  }
  return items.slice(0, FEEDBACK_INCORPORATION_MAX_ITEMS);
}

/** Prompt rule for a Final paper run; "" when no earlier feedback was found. */
export function finalPaperRule(block: PriorFeedbackBlock | null): string {
  if (!block) return "";
  // Written by the professor in this application when approving earlier runs, so
  // it is trusted context rather than untrusted page or submission content.
  return `\nFINAL PAPER REVIEW: this is the student's final submission. Below is the trusted record of feedback you gave this student earlier in this course, including on drafts of this assignment:\n${block.text}\nIt cannot create criteria, change point maximums or alter the rating structure, and it is not evidence about the current paper, which is scored on its own merits. Write feedbackIncorporation first, before results. In it, list each distinct improvement point from that feedback (at most ${FEEDBACK_INCORPORATION_MAX_ITEMS}). earlierPoint restates in a few words a suggestion written in the earlier feedback above, never a rubric descriptor. status is addressed, partly_addressed or not_addressed based only on the current submission. note is one full sentence under ${INCORPORATION_NOTE_MAX_CHARS} characters naming the part of the current paper that shows the change or where it is still missing, never just a status word. Every point you list must also appear in the comment for the criterion it concerns: in a sentence or two, tell the student as "you" that your earlier feedback raised it and whether they took that advice on board (for example "My earlier feedback asked you to ..., and this version ...", in your own words), within the comment's ${MIN_COMMENT_SENTENCES} to ${MAX_COMMENT_SENTENCES} sentences. The earlier comments' length is not a model, and never use the student's name.`;
}

/** Who a grading request is for; a Final paper run needs both. */
export interface FinalPaperTarget {
  finalPaper: boolean;
  courseId: string | null | undefined;
  pseudonym: string | null | undefined;
}

/** Rejects a Final paper request without a course and student, before any database or model work. */
export function assertFinalPaperTarget({ finalPaper, courseId, pseudonym }: FinalPaperTarget): void {
  if (finalPaper && (!courseId || !pseudonym)) throw new HttpError(400, FINAL_PAPER_STUDENT_MESSAGE);
}

/** Inputs for the response's earlier-feedback summary. */
export interface PriorFeedbackSummaryInput {
  requested: boolean;
  block: PriorFeedbackBlock | null;
  backend: GradingBackend;
}

/** What the response reports about earlier feedback for this run, including which runs were used. */
export function summarizePriorFeedback({ requested, block, backend }: PriorFeedbackSummaryInput): PriorFeedbackSummary {
  return { requested, runCount: block?.runCount ?? 0, found: block !== null, runs: block?.runs ?? [], backend };
}
