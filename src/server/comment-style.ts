// Voice rules for the student-facing grading comment and the deterministic
// clean-up applied to it after parsing. PROFESSOR_VOICE_RULE and the dash
// clean-up are also applied to announcements, discussion replies and
// introduction-video replies. The professor-only review note is never cleaned.
import { MAX_COMMENT_SENTENCES, MIN_COMMENT_SENTENCES } from "../shared/grading-limits.js";

/** Compact list of chatbot phrasing the comment must avoid (partly from ai-phrase-scan.ts, which is not exported). */
export const AVOIDED_PHRASES: readonly string[] = [
  "delve", "it is important to note", "furthermore", "in conclusion", "showcases", "a testament to",
  "overall, this", "this demonstrates"
];

/** Prompt block describing the two per-criterion text fields and the student comment's voice. */
export const STUDENT_COMMENT_RULE: string = `FIELDS: explanation is the Canvas comment to the student. reviewNote is a private note to the professor in 1 to 3 short sentences ("" if nothing needs flagging) and holds every item for professor review.
COMMENT STYLE: Write explanation as the professor addressing the student directly in second person throughout ("you", "your", and "I" where natural); never use the student's name, "the student", or "the professor". Write ${MIN_COMMENT_SENTENCES} to ${MAX_COMMENT_SENTENCES} sentences of business casual prose, formal but not stiff, with no headings, labels, bullets, or set template, and vary openings and organization. Say concretely what worked, what fell short, and how to improve, citing specific parts of the submission. Join related clauses with a comma and "and", "but", or "or" rather than choppy sentences, and use semicolons sparingly. Never use an em dash, en dash, or spaced hyphen. Avoid stock phrases such as ${AVOIDED_PHRASES.map((phrase) => `"${phrase}"`).join(", ")}.`;

/**
 * Shared voice rule for the announcement, discussion-reply and intro-video-reply
 * prompts. Each generator states its own length, person and format rules.
 */
export const PROFESSOR_VOICE_RULE: string = `VOICE: Write in business casual, formal from a professor to students but not rigid in structure, and vary how sentences open. Join related clauses with a comma and "and", "but", or "or" where it reads naturally. Never use an em dash, en dash, or spaced hyphen. Avoid stock phrases such as ${AVOIDED_PHRASES.map((phrase) => `"${phrase}"`).join(", ")}.`;

/**
 * Policy wording for a generator whose supplied material may mention a grading
 * policy. Kept out of PROFESSOR_VOICE_RULE because naming a policy there made the
 * local model invent one in short replies.
 */
export const GRADING_POLICY_TERM_RULE: string = `If the supplied material mentions a grading policy, call it "the course's grading policy".`;

export interface DashCleanup {
  text: string;
  replacements: number;
}

export interface StyledComment {
  text: string;
  dashReplacements: number;
  sentenceCount: number;
}

// Quoted words are the student's own or a title, so dashes inside them are never
// edited. Other parentheses are model asides and are cleaned, except citations
// such as (Porter, 2008, pp. 78 - 93) or (Smith, n.d.), which stay untouched,
// spaced page ranges included. A citation needs an author segment and a comma
// before the year, n.d. or page, so "(2021 - 2023)" and "(see the 2023 data)" are asides.
const QUOTED_SPAN = /"[^"\n]*"|\u201c[^\u201d\n]*\u201d/g;
const PARENTHESISED_SPAN = /\([^()\n]*\)/g;
const CITATION_MARKER = /\b[A-Z][^,()]*,\s*(?:\d{4}[a-z]?\b|n\.d\.)|,\s*pp?\.\s?\d/;
// Word range ends, as in "Monday - Friday", "May - June" or "9 am - 5 pm". Names
// are capitalised only, so the verb "may" never counts.
const CALENDAR_NAMES = "Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tues?|Wed|Thu(?:rs?)?|Fri|Sat|Sun|January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec";
const WORD_RANGE_START = new RegExp(`(?:\\d\\s?[aApP]\\.?[mM]\\.?|\\b(?:${CALENDAR_NAMES})\\.?)$`);
const WORD_RANGE_END = new RegExp(`^(?:${CALENDAR_NAMES})\\b(?!['\u2019])`);
// Em dash, horizontal bar or "--" always; an en dash only with a space or tab on
// at least one side; a single hyphen only with a space or tab on both sides.
// Tight hyphens (well-organized, 15-19) and tight en dashes (15\u201319) never match.
const DASH_PUNCTUATION = /[ \t]*(?:\u2014|\u2015|-{2,})[ \t]*|[ \t]+\u2013[ \t]*|[ \t]*\u2013[ \t]+|[ \t]+-[ \t]+/g;
const CLAUSE_PUNCTUATION = ",;:.!?";
const ABBREVIATION = /\b(?:e\.g|i\.e|et al|etc|vs|pp?|vol|eds?|dr|mr|mrs|ms|prof|inc|ltd)\./gi;
const DECIMAL_POINT = /(\d)\.(\d)/g;
const SENTENCE_BREAK = /(?<=[.!?]["\u201d\u2019)\]]*)\s+/;

function protectedRanges(text: string): Array<[number, number]> {
  const quoted = [...text.matchAll(QUOTED_SPAN)];
  const citations = [...text.matchAll(PARENTHESISED_SPAN)].filter((match) => CITATION_MARKER.test(match[0]));
  return [...quoted, ...citations].map((match): [number, number] =>
    [match.index, match.index + match[0].length]);
}

function isProtected(offset: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([start, end]) => offset >= start && offset < end);
}

function isDigit(character: string | undefined): boolean {
  return character !== undefined && character >= "0" && character <= "9";
}

/** A range starts after a digit, a percent sign, a time or a day or month name, as in 15, 10%, 9 am or Monday. */
function isRangeStart(text: string, offset: number): boolean {
  const previous = text[offset - 1];
  return isDigit(previous) || previous === "%" || WORD_RANGE_START.test(text.slice(Math.max(0, offset - 16), offset));
}

/** A range ends before a digit, a dollar amount or a day or month name, as in 19, $10 or Friday. */
function isRangeEnd(text: string, index: number): boolean {
  return isDigit(text[index]) || (text[index] === "$" && isDigit(text[index + 1]))
    || WORD_RANGE_END.test(text.slice(index, index + 12));
}

function isLineEdge(character: string | undefined): boolean {
  return character === undefined || character === "\n" || character === "\r";
}

/** Chooses the text that replaces one dash from the characters on either side of it. */
function dashReplacement(previous: string | undefined, next: string | undefined): string {
  if (isLineEdge(previous) || isLineEdge(next)) return "";
  // An aside that opens or closes on the dash, as in "(— aside)", just loses it.
  if (previous === "(" || next === ")") return "";
  if (next !== undefined && CLAUSE_PUNCTUATION.includes(next)) return "";
  if (previous !== undefined && CLAUSE_PUNCTUATION.includes(previous)) return " ";
  return ", ";
}

/**
 * Replaces dashes used as sentence punctuation with a comma or the smallest
 * correct alternative. A spaced range such as "15 - 19", "Monday - Friday" or
 * "9 am - 5 pm" becomes "15-19", "Monday-Friday" or "9 am-5 pm"; tight ranges,
 * hyphenated words, quoted text and citations are left unchanged.
 * Sentence content is never rewritten.
 */
export function replaceDashPunctuation(text: string): DashCleanup {
  const ranges = protectedRanges(text);
  let output = "";
  let cursor = 0;
  let replacements = 0;
  for (const match of text.matchAll(DASH_PUNCTUATION)) {
    const offset = match.index;
    const end = offset + match[0].length;
    const isRange = isRangeStart(text, offset) && isRangeEnd(text, end);
    if (isProtected(offset, ranges) || (isRange && !/[ \t]/.test(match[0]))) continue;
    // Trimming what was already written keeps back-to-back dashes from leaving ", ,".
    output = (output + text.slice(cursor, offset)).replace(/[ \t]+$/, "");
    output += isRange ? "-" : dashReplacement(output.at(-1), text[end]);
    cursor = end;
    replacements += 1;
  }
  return { text: output + text.slice(cursor), replacements };
}

/**
 * Removes reasoning blocks a local model may leak into plain-text output: Qwen's
 * <think>...</think> and Gemma 4's <|channel>thought ... <channel|>.
 */
export function stripModelReasoning(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<\|channel>thought[\s\S]*?<channel\|>/gi, "");
}

/** Counts sentences, ignoring periods in common abbreviations and decimals. */
export function countSentences(text: string): number {
  const masked = text
    .replace(ABBREVIATION, (abbreviation) => abbreviation.replace(/\./g, ""))
    .replace(DECIMAL_POINT, "$1$2");
  return masked.split(SENTENCE_BREAK).filter((part) => part.trim()).length;
}

/** True when a comment's sentence count is inside the requested range (used for logging only). */
export function isSentenceCountInRange(count: number): boolean {
  return count >= MIN_COMMENT_SENTENCES && count <= MAX_COMMENT_SENTENCES;
}

/** Dash clean-up then sentence count, applied to the generated student comment only. */
export function tidyStudentComment(text: string): StyledComment {
  const cleaned = replaceDashPunctuation(text);
  return {
    text: cleaned.text.trim(),
    dashReplacements: cleaned.replacements,
    sentenceCount: countSentences(cleaned.text)
  };
}
