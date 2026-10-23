// Limits shared by the browser and the server so a value the professor can type
// is always a value the API accepts.

/**
 * Longest approved Canvas comment, in characters. Enforced by the textarea, the
 * save-run endpoint, and the approval PATCH. Claude comments measured up to 2,510
 * characters, so this leaves about 1.6x headroom.
 */
export const MAX_APPROVED_COMMENT_LENGTH = 4_000;

/**
 * Longest model explanation the server passes through unchanged. Kept below
 * MAX_APPROVED_COMMENT_LENGTH so a generated comment always leaves room to type.
 * Longer output is cut to this length, ends with a visible "Comment shortened"
 * note, and is flagged for review.
 */
export const MAX_GENERATED_COMMENT_LENGTH = 3_500;

/** Longest rating label stored for a suggestion or an approval. */
export const MAX_RATING_LABEL_LENGTH = 200;

/** Longest professor-only review note stored per criterion. Not part of the Canvas comment. */
export const MAX_REVIEW_NOTE_LENGTH = 1_000;

/** Sentence range the prompt asks for in each student comment. Logged, never enforced. */
export const MIN_COMMENT_SENTENCES = 5;
export const MAX_COMMENT_SENTENCES = 8;

/** Ollama grammar ceiling for one student comment: 8 full sentences of about 200 characters. */
export const COMMENT_GRAMMAR_MAX_CHARS = 1_600;

/**
 * Ollama grammar ceiling for the professor-only review note (1 to 3 sentences).
 * Raised from 400, where notes were cut mid-sentence. Stays below
 * MAX_REVIEW_NOTE_LENGTH so the stored bound always holds a full note.
 */
export const REVIEW_NOTE_GRAMMAR_MAX_CHARS = 600;

/** Most earlier-feedback points the Final paper review lists. */
export const FEEDBACK_INCORPORATION_MAX_ITEMS = 8;

/** Longest paraphrase of one earlier feedback point, in characters. */
export const EARLIER_POINT_MAX_CHARS = 200;

/** Longest note on whether the current paper took one earlier point on board, in characters. */
export const INCORPORATION_NOTE_MAX_CHARS = 300;

/**
 * Fewest words an incorporation note needs to be kept. Shorter notes, such as a
 * bare "addressed" from the local model, say nothing about the current paper.
 */
export const INCORPORATION_NOTE_MIN_WORDS = 4;

/** Shown beside the Final paper checkbox and returned by the API when no student is selected. */
export const FINAL_PAPER_STUDENT_MESSAGE = "Select the student so their earlier feedback can be found.";
