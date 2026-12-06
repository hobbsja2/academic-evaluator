// Grading-prompt rules for a graded discussion capture (built by discussions.ts).
// Both grading backends receive the same text.
import { discussionCitationCheck } from "./discussion-citations.js";
import { writeStructuredLog } from "./logger.js";

const INITIAL_SECTION_MARKER = "=== INITIAL DISCUSSION RESPONSE";
// The capture labels each reply's classmate "Peer 1", "Peer 2" and so on. The local
// model copied those labels into comments, so the grading prompt drops them.
const REPLY_HEADER_PEER = /^(=== REPLY \d+ OF \d+ \u2014 to )Peer \d+\b/gm;
const EXCERPT_PEER = /^Peer \d+ wrote \(excerpt\):/gm;

/** True when the submission text is a discussion capture with labelled sections. */
export function isDiscussionCapture(submissionText: string): boolean {
  return submissionText.includes(INITIAL_SECTION_MARKER);
}

/** Submission text for the grading prompt, with the numbered peer labels replaced. */
export function withoutPeerLabels(submissionText: string): string {
  return submissionText
    .replace(REPLY_HEADER_PEER, "$1a classmate")
    .replace(EXCERPT_PEER, "The classmate wrote (excerpt):");
}

/** How to read the labelled sections and the computed timeliness facts. */
export const DISCUSSION_SECTION_RULE: string = `
This submission is a graded discussion split into labelled sections: one INITIAL DISCUSSION RESPONSE followed by zero or more REPLY sections addressed to classmates whose names are withheld deliberately; do not treat that as a deficiency. When a criterion concerns the initial response, judge only that section. When a criterion concerns engagement with classmates, judge only the REPLY sections, weighing both how many there are and whether each adds substance beyond agreement. A section stating that no entries were found means the student did not submit that part; reflect that in the relevant criterion instead of assuming the content appears elsewhere.
The TIMELINESS section states already-computed calendar facts: whether the initial response met its deadline and whether the replies fall on more than one date. Treat those YES/NO verdicts as authoritative. Never recompute them, never infer timeliness from timestamps elsewhere in the submission, and do not second-guess the time zone. For any criterion about timely or distributed participation, apply those verdicts directly and state the facts in plain words in the comment, never quoting YES or NO or mentioning the TIMELINESS section. Where a verdict reads CANNOT BE DETERMINED, never call that part on time or late in the comment; explain the gap in reviewNote and set reviewRequired true rather than guessing.`;

// Placed just before the submission text so the local model applies it to each reply.
const DISCUSSION_CITATION_RULE = `
DISCUSSION CITATIONS: replies may reuse sources from the student's own INITIAL DISCUSSION RESPONSE without citing them again. The CITATION CHECK section below lists each reply sentence that states a number, with a computed verdict. Treat those verdicts as authoritative and never recompute them:
1. CITED IN THE REPLY or CITED IN THE INITIAL RESPONSE: the fact is sourced. Never call it missing, never ask for it to be cited again, and never deduct for it.
2. NO CITATION IN THE REPLY OR THE INITIAL RESPONSE: unless the sentence is only the student's personal experience or opinion, say in explanation and reviewNote that this specific fact has no citation, apply the rubric's sourcing requirement to it, and set reviewRequired true. Never describe such a fact as cited or supported.
For a reply fact with no number, such as a named study, it is sourced when the reply names its source or the initial response cites a source for the same fact; raise a missing citation only when neither does. Never mention the CITATION CHECK section or its verdict wording in explanation.
REPLY NAMES IN COMMENTS: every time explanation or reviewNote mentions a reply, name it by what it discusses, as in "your reply about minimum wage policy" or "in your reply on classroom technology". Never write "first reply", "second reply", "another reply", "Reply 1", or "Peer 1", and never guess a classmate's name.`;

/**
 * Citation rule plus the computed CITATION CHECK section for a discussion capture.
 * Only counts are logged, never the student's text.
 */
export function discussionCitationPrompt(submissionText: string): string {
  const check = discussionCitationCheck(submissionText);
  writeStructuredLog("info", "discussion_citation_check", {
    replyFactCount: check.factCount, uncitedFactCount: check.uncitedCount
  });
  return `${DISCUSSION_CITATION_RULE}\n${check.section}`;
}
