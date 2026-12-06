import { z } from "zod";
import type { CatalogMatch } from "../shared/types.js";
import { config } from "./config.js";
import { writeStructuredLog } from "./logger.js";

/** A catalog match plus topic context (subjects or abstract) that only the prompt sees. */
export interface CatalogRecord extends CatalogMatch {
  context: string;
}

export interface LookedUpReference {
  entry: string;
  record: CatalogRecord;
}

const HEADING_PATTERN = /^(references?|bibliography|works cited|sources cited|reference list|sources)\s*:?$/i;
const MIN_ENTRY_CHARS = 15;
const MAX_ENTRY_CHARS = 500;
const MAX_CONTEXT_CHARS = 500;
const CANDIDATE_ROWS = 3;
const LOOKUP_CONCURRENCY = 4;
// Share of a catalog title's words that must appear in the entry to count as the same work.
const TITLE_MATCH_THRESHOLD = 0.8;
const MIN_TITLE_WORDS = 2;
// A main title with fewer significant words than this is matched together with its subtitle.
const MIN_DISTINCT_TITLE_WORDS = 3;
const USER_AGENT = "CourseGradingAssist/0.1 (reference check)";

const NO_MATCH: CatalogRecord = {
  status: "not_found", source: null, title: null, authors: [], year: null, url: null, viaReview: false, context: ""
};
const FAILED: CatalogRecord = { ...NO_MATCH, status: "lookup_failed" };

const crossrefSchema = z.object({
  message: z.object({
    items: z.array(z.object({
      title: z.array(z.string()).catch([]),
      author: z.array(z.object({ given: z.string().optional(), family: z.string().optional() })).catch([]),
      issued: z.object({ "date-parts": z.array(z.array(z.number().nullable())) }).optional().catch(undefined),
      URL: z.string().optional().catch(undefined),
      abstract: z.string().optional().catch(undefined),
      subject: z.array(z.string()).catch([])
    })).catch([])
  })
});

const openLibrarySchema = z.object({
  docs: z.array(z.object({
    key: z.string().optional().catch(undefined),
    title: z.string().optional().catch(undefined),
    author_name: z.array(z.string()).catch([]),
    first_publish_year: z.number().optional().catch(undefined),
    subject: z.array(z.string()).catch([])
  })).catch([])
});

/**
 * Returns the lines after the last reference-list heading (References, Bibliography,
 * Works Cited, ...). Each non-trivial line is treated as one entry.
 */
export function extractReferenceEntries(submissionText: string, maxEntries: number): { found: boolean; entries: string[] } {
  const lines = submissionText.split(/\r?\n/).map((line) => line.trim());
  let start = -1;
  for (let index = lines.length - 1; index >= 0; index--) {
    if (HEADING_PATTERN.test(lines[index])) { start = index; break; }
  }
  if (start < 0) return { found: false, entries: [] };
  const entries = lines.slice(start + 1)
    .filter((line) => line.length >= MIN_ENTRY_CHARS)
    .slice(0, maxEntries)
    .map((line) => line.slice(0, MAX_ENTRY_CHARS));
  return { found: true, entries };
}

const STOP_WORDS = new Set(["the", "and", "for", "with", "from", "into"]);

function words(text: string): string[] {
  return text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
}

/** Share of `part`'s words that also appear in `whole`; 0 when `part` is too short to judge. */
function overlap(part: string, whole: string): number {
  const partWords = words(part);
  if (partWords.length < MIN_TITLE_WORDS) return 0;
  const wholeWords = new Set(words(whole));
  return partWords.filter((word) => wholeWords.has(word)).length / partWords.length;
}

/**
 * How well a catalog title matches an entry. Both directions must agree: the catalog
 * title must appear in the entry, and the entry's main title (before any colon) must
 * appear in the catalog title. The second check rejects series names and chapters.
 */
function titleMatchScore(catalogTitle: string, entry: string): number {
  const fullTitle = guessTitle(entry);
  // A short main title ("Psalms. Volume 1") matches too many books, so use the subtitle too.
  const required = words(mainTitle(fullTitle)).length >= MIN_DISTINCT_TITLE_WORDS ? mainTitle(fullTitle) : fullTitle;
  return Math.min(overlap(catalogTitle, entry), overlap(required, catalogTitle));
}

// Crossref indexes book reviews under titles like "Book Title, by Author" or
// "Book Title Edited by ...". A review shows the book exists, so its title is kept
// without the byline and the record is marked viaReview.
const REVIEW_BYLINE = /(,\s+by\s+|\s+edited by\s+).*$/i;
const REVIEW_PREFIX = /^review of\s+/i;

function reviewedTitle(title: string): string | null {
  if (REVIEW_PREFIX.test(title)) return title.replace(REVIEW_PREFIX, "").replace(REVIEW_BYLINE, "").trim();
  return REVIEW_BYLINE.test(title) ? title.replace(REVIEW_BYLINE, "").trim() : null;
}

function mainTitle(title: string): string {
  return title.split(":")[0].trim();
}

/** Best guess at the title: quoted text, else the longest period-separated segment after the authors. */
export function guessTitle(entry: string): string {
  const quoted = entry.match(/[“"]([^”"]{8,})[”"]/);
  if (quoted) return quoted[1].trim();
  const segments = entry.split(/\.\s+/).map((segment) => segment.replace(/\(\d{4}[a-z]?\)/g, "").trim());
  // The first segment is the author list in Chicago, APA and MLA entries.
  const candidates = segments.length >= 3 ? segments.slice(1) : segments;
  return candidates.reduce((best, segment) => (words(segment).length > words(best).length ? segment : best), "");
}

const DEFAULT_RETRY_DELAY_MS = 2_000;
const MAX_RETRY_DELAY_MS = 5_000;
const NETWORK_RETRY_DELAY_MS = 500;

class CatalogHttpError extends Error {
  constructor(readonly status: number, readonly retryAfterMs: number) {
    super(`Catalog returned ${status}`);
  }
}

function retryAfterMs(header: string | null): number {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(MAX_RETRY_DELAY_MS, seconds * 1000) : DEFAULT_RETRY_DELAY_MS;
}

async function fetchOnce(url: URL): Promise<unknown> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    signal: AbortSignal.timeout(config.referenceLookupTimeoutMs)
  });
  if (!response.ok) throw new CatalogHttpError(response.status, retryAfterMs(response.headers.get("retry-after")));
  return response.json();
}

// Crossref's free public pool allows one request at a time, so its calls are queued.
let crossrefTurn: Promise<void> = Promise.resolve();

function oneCrossrefAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = crossrefTurn.then(task, task);
  crossrefTurn = run.then(() => undefined, () => undefined);
  return run;
}

/** One retry: both catalogs drop the occasional request, especially the first connection. */
async function fetchJson(url: URL): Promise<unknown> {
  try {
    return await fetchOnce(url);
  } catch (error) {
    const status = error instanceof CatalogHttpError ? error.status : null;
    const delayMs = error instanceof CatalogHttpError ? error.retryAfterMs : NETWORK_RETRY_DELAY_MS;
    // Host, status and error name only; never entry text.
    writeStructuredLog("info", "reference_lookup_retry", {
      host: url.host, status, errorType: error instanceof Error ? error.name : "UnknownError", delayMs
    });
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return fetchOnce(url);
  }
}

function bounded(text: string): string {
  return text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_CONTEXT_CHARS);
}

async function searchCrossref(entry: string): Promise<CatalogRecord[]> {
  const url = new URL(config.crossrefWorksUrl);
  const params = new URLSearchParams({
    "query.bibliographic": entry, rows: String(CANDIDATE_ROWS), select: "title,author,issued,URL,abstract,subject"
  });
  // An email address moves requests into Crossref's higher-limit "polite" pool.
  if (config.crossrefMailto) params.set("mailto", config.crossrefMailto);
  url.search = params.toString();
  const parsed = crossrefSchema.parse(await oneCrossrefAtATime(() => fetchJson(url)));
  return parsed.message.items.map((item): CatalogRecord => {
    const title = item.title[0] ?? null;
    const reviewed = title ? reviewedTitle(title) : null;
    return {
      status: "found",
      source: "crossref",
      title: reviewed ?? title,
      // A review's author and date are the reviewer's, not the book's.
      authors: reviewed ? [] : item.author.map((author) => [author.given, author.family].filter(Boolean).join(" ")).filter(Boolean).slice(0, 6),
      year: reviewed ? null : item.issued?.["date-parts"][0]?.[0] ?? null,
      url: item.URL ?? null,
      viaReview: reviewed !== null,
      context: bounded(item.abstract ?? item.subject.join(", "))
    };
  });
}

async function searchOpenLibrary(entry: string): Promise<CatalogRecord[]> {
  // Open Library's title search finds nothing when the subtitle is included.
  const title = mainTitle(guessTitle(entry));
  if (words(title).length < MIN_TITLE_WORDS) return [];
  const url = new URL(config.openLibrarySearchUrl);
  url.search = new URLSearchParams({
    title, limit: String(CANDIDATE_ROWS), fields: "key,title,author_name,first_publish_year,subject"
  }).toString();
  const parsed = openLibrarySchema.parse(await fetchJson(url));
  return parsed.docs.map((doc) => ({
    status: "found",
    source: "openlibrary",
    title: doc.title ?? null,
    authors: doc.author_name.slice(0, 6),
    year: doc.first_publish_year ?? null,
    url: doc.key ? `https://openlibrary.org${doc.key}` : null,
    viaReview: false,
    context: bounded(doc.subject.slice(0, 12).join(", "))
  }));
}

/** Looks one entry up in both catalogs and keeps the candidate whose title best matches it. */
async function lookUpEntry(entry: string): Promise<CatalogRecord> {
  const outcomes = await Promise.allSettled([searchCrossref(entry), searchOpenLibrary(entry)]);
  const candidates = outcomes.flatMap((outcome) => (outcome.status === "fulfilled" ? outcome.value : []));
  let best: CatalogRecord | null = null;
  let bestScore = 0;
  for (const candidate of candidates) {
    // A direct record beats a review of the same book.
    const score = candidate.title ? titleMatchScore(candidate.title, entry) - (candidate.viaReview ? 0.01 : 0) : 0;
    if (score > bestScore) { best = candidate; bestScore = score; }
  }
  if (best && bestScore >= TITLE_MATCH_THRESHOLD) return best;
  // "Not located" only when both catalogs answered; an outage must not look like a missing source.
  return outcomes.some((outcome) => outcome.status === "rejected") ? FAILED : NO_MATCH;
}

/** Runs lookups with a small concurrency limit so a long list does not flood the catalogs. */
export async function lookUpReferences(entries: string[]): Promise<LookedUpReference[]> {
  const startedAt = Date.now();
  const results: LookedUpReference[] = new Array(entries.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < entries.length) {
      const index = next++;
      results[index] = { entry: entries[index], record: await lookUpEntry(entries[index]) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(LOOKUP_CONCURRENCY, entries.length) }, worker));
  // Counts only: reference text is student content and is never logged.
  writeStructuredLog("info", "reference_lookup_done", {
    entryCount: entries.length,
    foundCount: results.filter((item) => item.record.status === "found").length,
    notFoundCount: results.filter((item) => item.record.status === "not_found").length,
    failedCount: results.filter((item) => item.record.status === "lookup_failed").length,
    milliseconds: Date.now() - startedAt
  });
  return results;
}
