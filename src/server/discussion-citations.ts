// Computed citation facts for a graded discussion capture. The local 4B model could
// not tell on its own whether a reply fact was cited in the initial response, so the
// server checks each numbered fact in each reply and states the verdict, as it does
// for timeliness. Facts without a number are left to the prompt rule.

const SECTION_HEADER = /^=== (INITIAL DISCUSSION RESPONSE|REPLY \d+ OF \d+)[^\n]*===$/gm;
const REPLY_BODY_PREFIX = "Student's reply:";
const REFERENCE_HEADING = /^[ \t]*(?:references?|reference list|works cited|bibliography|sources)[ \t]*:?[ \t]*$/im;
// (Author, 2015), (Author et al., 2015, p. 4), (Author, n.d.) and Author (2015) or Author et al. (2015).
const PARENTHETICAL_CITATION = /\([^()]*[A-Za-z][^()]*,\s*(?:\d{4}[a-z]?|n\.d\.)[^()]*\)/g;
const NARRATIVE_CITATION = /\b[A-Z][A-Za-z'\u2019-]+(?:\s+et al\.|\s+(?:and|&)\s+[A-Z][A-Za-z'\u2019-]+)?\s+\((?:\d{4}[a-z]?|n\.d\.)\)/g;
const NUMBER = /\d[\d,.]*\d|\d/g;
// A candidate break: end punctuation, space, then a capital or an opening quote. "(" is
// not a sentence start, so "Bloom et al. (2015)" stays in one sentence.
const SENTENCE_BREAK_CANDIDATE = /[.!?]\s+(?=[A-Z"\u201c])/g;
// Text ending in one of these does not end a sentence: initialisms and dotted
// abbreviations ("U.S.", "U.K.", "e.g.", "i.e.") and "et al.".
const ABBREVIATION_ENDING = /(?:\b(?:[A-Za-z]\.){2,}|\bal\.)$/;
// Reference entries that open with one of these do not name an author.
const NON_AUTHOR_WORDS: ReadonlySet<string> = new Set(["the", "and", "for", "from", "with"]);
const MAX_LISTED_FACT_CHARS = 240;

type FactVerdict = "CITED IN THE REPLY" | "CITED IN THE INITIAL RESPONSE" | "NO CITATION IN THE REPLY OR THE INITIAL RESPONSE";

interface ReplyFact {
  sentence: string;
  verdict: FactVerdict;
}

interface InitialSources {
  citations: string[];
  /** Significant numbers of each initial-response sentence that carries a citation, one set per sentence. */
  citedSentenceNumbers: Array<Set<string>>;
  /** First word of each reference-list entry, lower case. */
  referenceAuthors: Set<string>;
}

interface CaptureSections {
  initial: string;
  replies: Array<{ label: string; body: string }>;
}

/** Splits the capture into the initial response and the student's reply texts. */
function splitSections(submissionText: string): CaptureSections {
  const headers = [...submissionText.matchAll(SECTION_HEADER)];
  const sections: CaptureSections = { initial: "", replies: [] };
  headers.forEach((header, index) => {
    const start = header.index + header[0].length;
    const end = headers[index + 1]?.index ?? submissionText.length;
    // Any later non-section block (the no-replies note) ends the section too.
    const body = submissionText.slice(start, end).split(/\n=== /)[0].trim();
    if (header[1] === "INITIAL DISCUSSION RESPONSE") {
      sections.initial += `${body}\n`;
      return;
    }
    const replyStart = body.indexOf(REPLY_BODY_PREFIX);
    const replyText = replyStart >= 0 ? body.slice(replyStart + REPLY_BODY_PREFIX.length) : body;
    sections.replies.push({ label: header[1], body: replyText.trim() });
  });
  return sections;
}

function citationsIn(text: string): string[] {
  return [...text.matchAll(PARENTHETICAL_CITATION), ...text.matchAll(NARRATIVE_CITATION)].map((match) => match[0]);
}

function numbersIn(text: string): string[] {
  const withoutCitations = text.replace(PARENTHETICAL_CITATION, " ").replace(NARRATIVE_CITATION, " ");
  return [...withoutCitations.matchAll(NUMBER)].map((match) => match[0].replace(/,/g, "").replace(/\.$/, ""));
}

/** True when the sentence so far has an unclosed "(" that a later ")" in the text closes. */
function insideParentheses(sentenceSoFar: string, rest: string): boolean {
  let depth = 0;
  for (const character of sentenceSoFar) {
    if (character === "(") depth += 1;
    else if (character === ")" && depth > 0) depth -= 1;
  }
  return depth > 0 && rest.includes(")");
}

/** Splits at sentence ends, but not at an abbreviation's period or a period inside parentheses. */
function sentencesOf(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_BREAK_CANDIDATE)) {
    const end = match.index + 1;
    const sentenceSoFar = text.slice(start, end);
    if (ABBREVIATION_ENDING.test(sentenceSoFar) || insideParentheses(sentenceSoFar, text.slice(end))) continue;
    sentences.push(sentenceSoFar);
    start = match.index + match[0].length;
  }
  sentences.push(text.slice(start));
  return sentences.map((sentence) => sentence.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function readInitialSources(initial: string): InitialSources {
  const heading = REFERENCE_HEADING.exec(initial);
  const body = heading ? initial.slice(0, heading.index) : initial;
  const referenceLines = heading ? initial.slice(heading.index + heading[0].length).split("\n") : [];
  const citedSentenceNumbers = sentencesOf(body)
    .filter((sentence) => citationsIn(sentence).length > 0)
    .map((sentence) => new Set(significantNumbersIn(sentence)));
  const referenceAuthors = new Set(referenceLines
    .map((line) => line.trim().split(/[\s,.]+/)[0]?.toLowerCase() ?? "")
    .filter((word) => word.length >= 3 && !NON_AUTHOR_WORDS.has(word)));
  return { citations: [...new Set(citationsIn(body))], citedSentenceNumbers, referenceAuthors };
}

/** Single digits ("4 years", "3 points") are too common to identify a fact, so they never match. */
function significantNumbersIn(text: string): string[] {
  return numbersIn(text).filter((value) => value.replace(/\D/g, "").length > 1);
}

/** True when one cited initial sentence states every significant number of the reply sentence. */
function sameFactInInitial(sentence: string, sources: InitialSources): boolean {
  const replyNumbers = significantNumbersIn(sentence);
  if (!replyNumbers.length) return false;
  return sources.citedSentenceNumbers.some((cited) => replyNumbers.every((value) => cited.has(value)));
}

function namesReferenceAuthor(sentence: string, authors: Set<string>): boolean {
  return sentence.split(/[^A-Za-z'\u2019-]+/).some((word) => /^[A-Z]/.test(word) && authors.has(word.toLowerCase()));
}

function judgeFact(sentence: string, sources: InitialSources): FactVerdict {
  if (citationsIn(sentence).length) return "CITED IN THE REPLY";
  if (sameFactInInitial(sentence, sources) || namesReferenceAuthor(sentence, sources.referenceAuthors)) return "CITED IN THE INITIAL RESPONSE";
  return "NO CITATION IN THE REPLY OR THE INITIAL RESPONSE";
}

function replyFacts(body: string, sources: InitialSources): ReplyFact[] {
  return sentencesOf(body)
    .filter((sentence) => numbersIn(sentence).length > 0)
    .map((sentence) => ({ sentence, verdict: judgeFact(sentence, sources) }));
}

function clip(sentence: string): string {
  return sentence.length > MAX_LISTED_FACT_CHARS ? `${sentence.slice(0, MAX_LISTED_FACT_CHARS)}...` : sentence;
}

export interface DiscussionCitationCheck {
  section: string;
  factCount: number;
  uncitedCount: number;
}

/** Builds the CITATION CHECK prompt section; counts are returned for logging. */
export function discussionCitationCheck(submissionText: string): DiscussionCitationCheck {
  const sections = splitSections(submissionText);
  const sources = readInitialSources(sections.initial);
  const lines: string[] = [`Sources cited in the initial response: ${sources.citations.join("; ") || "none found"}`];
  let factCount = 0;
  let uncitedCount = 0;
  for (const reply of sections.replies) {
    const facts = replyFacts(reply.body, sources);
    factCount += facts.length;
    uncitedCount += facts.filter((fact) => fact.verdict.startsWith("NO CITATION")).length;
    lines.push(`${reply.label}: ${facts.length ? "" : "no sentence with a number"}`);
    facts.forEach((fact) => lines.push(`- "${clip(fact.sentence)}" => ${fact.verdict}`));
  }
  const section = `=== CITATION CHECK (computed from the sections above; authoritative, do not recalculate) ===\n${lines.join("\n")}`;
  return { section, factCount, uncitedCount };
}
