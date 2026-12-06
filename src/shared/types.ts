export interface Course {
  id: string;
  code: string;
  section: string;
  title: string | null;
  term: string;
  startDate: string;
  endDate: string;
  purgeAfter: string;
  canvasCourseId: string | null;
  canvasUrl: string | null;
  gradingPolicy: string | null;
  createdAt: string;
}

export interface NormalizedRating {
  sourceId: string;
  label: string | null;
  description: string | null;
  points: number | null;
}

export interface NormalizedCriterion {
  sourceId: string;
  name: string | null;
  description: string | null;
  maximumPoints: number | null;
  ratings: NormalizedRating[];
}

export interface NormalizedRubric {
  courseId: string | null;
  courseName: string | null;
  assignmentId: string | null;
  assignmentName: string | null;
  assignmentDirections: string | null;
  rubricTitle: string | null;
  totalPoints: number | null;
  capturedAt: string;
  sourceUrl: string | null;
  criteria: NormalizedCriterion[];
  source: "extension" | "fixture";
}

export type AttachmentRole = "template" | "instructions" | "reference";

export interface AssignmentAttachment {
  id: string;
  assignmentId: string;
  fileName: string;
  role: AttachmentRole;
  includeInGrading: boolean;
  requirements: string | null;
  extractedCharacters: number;
  updatedAt: string;
}

export interface DiscussionTimeliness {
  timeZone: string;
  dueAt: string | null;
  onTimeDeadline: string | null;
  initialPostAt: string | null;
  initialOnTime: boolean | null;
  replyDates: Array<string | null>;
  repliesDistributed: boolean | null;
}

export interface StagedDiscussionSubmission {
  assignmentName: string | null;
  assignmentDirections: string | null;
  capturedAt: string;
  expiresAt: string;
  initialPostCount: number;
  replyCount: number;
  characters: number;
  timeliness: DiscussionTimeliness;
  text: string;
}

export interface AttachmentFinding {
  requirement: string;
  satisfied: boolean;
  note: string;
}

/**
 * Advisory estimate of how much AI generation shaped a submission. 0 means more
 * likely than not written solely by a human; 10 means heavy AI use throughout.
 * It never changes criterion points.
 */
export interface AiUseAssessment {
  score: number;
  aiIndicators: AiUseIndicator[];
  humanIndicators: AiUseIndicator[];
  summary: string;
  /** Indicators dropped because their quote was not found in the submission. */
  unverifiedCount: number;
  /** True when the score was lowered because no AI indicator could be verified. */
  scoreCapped: boolean;
  /** Stock chatbot phrases found by the server's deterministic scan. */
  stockPhrases: string[];
  /** Distinct stock phrases per 1,000 words. */
  phraseDensity: number;
  /** True when the phrase density raised the model's score to a minimum. */
  phraseFloorApplied: boolean;
}

/** One observation, anchored to a verbatim quote from the submission. */
export interface AiUseIndicator {
  quote: string;
  observation: string;
}

export type CatalogStatus = "found" | "not_found" | "lookup_failed";

/** The best public-catalog match for one reference entry (Crossref or Open Library). */
export interface CatalogMatch {
  status: CatalogStatus;
  source: "crossref" | "openlibrary" | null;
  title: string | null;
  authors: string[];
  year: number | null;
  url: string | null;
  /** True when the only record is a published review of the work, which still shows it exists. */
  viaReview: boolean;
}

export interface ReferenceEntryCheck {
  entry: string;
  catalog: CatalogMatch;
  citedInText: boolean;
  /** Mismatches between the entry, its in-text citations and the catalog record. */
  detailIssues: string;
}

export type CitationTopicFit = "fits" | "unclear" | "does_not_fit" | "no_matching_reference";

export interface InTextCitationCheck {
  citation: string;
  /** Verbatim text from the submission that the citation supports. */
  claim: string;
  topicFit: CitationTopicFit;
  note: string;
}

export interface QuotationCheck {
  quote: string;
  citation: string;
  status: "not_verifiable" | "likely_mismatch";
  note: string;
}

/**
 * Advisory check of the reference list and in-text citations (Claude backend only).
 * Shown for the current session; never saved and never changes criterion points.
 */
export interface ReferenceCheck {
  referenceListFound: boolean;
  references: ReferenceEntryCheck[];
  citations: InTextCitationCheck[];
  quotations: QuotationCheck[];
  summary: string;
  /** Citations or quotations dropped because their text was not found in the submission. */
  unverifiedCount: number;
}

export interface AttachmentSnapshot {
  fileName: string;
  role: AttachmentRole;
  requirements: string;
}

export interface InstructorProfile {
  courseId: string;
  resumeText: string | null;
  courseIntroduction: string | null;
  updatedAt: string | null;
}

export interface AnnouncementDraft {
  model: string;
  announcement: string;
}

/**
 * One imported roster row. `name` is the student's real name and is used for
 * display and selection only; every request body and saved run carries the
 * course-scoped `pseudonym` instead.
 */
export interface RosterStudent {
  id: string;
  pseudonym: string;
  name: string | null;
}

export type GradingBackend = "ollama" | "claude";

export interface GradeCriterionResult {
  resultId?: string;
  criterionId: string;
  suggestedRating: string;
  suggestedPoints: number;
  /** Student-facing comment; pre-fills approvedExplanation. */
  explanation: string;
  /** Professor-only note; "" when nothing is flagged. Never part of the Canvas comment. */
  reviewNote: string;
  evidence: string[];
  confidence: number;
  reviewRequired: boolean;
  approvedRating: string;
  approvedPoints: number;
  approvedExplanation: string;
}

/** Whether a final paper took one earlier feedback point on board. */
export type IncorporationStatus = "addressed" | "partly_addressed" | "not_addressed";

/**
 * One earlier feedback point assessed against a final paper. Professor-only:
 * shown in the Feedback incorporation panel and never part of a Canvas comment.
 */
export interface FeedbackIncorporationItem {
  earlierPoint: string;
  status: IncorporationStatus;
  note: string;
}

/**
 * What a grading run did with earlier saved feedback. `requested` is true only
 * for a Final paper run. Professor-only, never part of a Canvas comment.
 */
export interface PriorFeedbackSummary {
  requested: boolean;
  runCount: number;
  found: boolean;
  /** The earlier runs whose feedback was used, newest first, so the professor can see what the paper was compared with. */
  runs: PriorFeedbackRunLabel[];
  /** Backend that wrote the review; the panel adds a caveat for the local model. */
  backend: GradingBackend;
}

/** Identifies one earlier saved run by assignment and date only (no student name). */
export interface PriorFeedbackRunLabel {
  assignmentTitle: string;
  /** YYYY-MM-DD. */
  gradedOn: string;
}

/** Where an introduction video came from. Never includes a URL or file name. */
export type IntroVideoSourceKind = "upload" | "media-object" | "media-attachment" | "file" | "direct" | "studio";

export interface IntroVideoComponentStatus {
  available: boolean;
  reason: string | null;
}

export interface IntroVideoStatus {
  /** True when ffmpeg, the transcriber, and the Ollama model are all available. */
  ready: boolean;
  ffmpeg: IntroVideoComponentStatus;
  transcriber: IntroVideoComponentStatus & { model: string };
  ollama: { available: boolean; model: string; modelAvailable: boolean };
  maxBytes: number;
  maxDurationSeconds: number;
  acceptedExtensions: string[];
  captureTtlMinutes: number;
}

/** Metadata for a SpeedGrader capture waiting in a temp folder. No media content. */
export interface StagedIntroVideo {
  bytes: number;
  durationSeconds: number | null;
  contentType: string;
  sourceKind: IntroVideoSourceKind;
  capturedAt: string;
  expiresAt: string;
}

export interface IntroVideoTimings {
  probeMs: number;
  extractMs: number;
  transcribeMs: number;
  replyMs: number;
  totalMs: number;
}

/** Returned once and held only in browser memory; the server keeps none of it. */
export interface IntroVideoResult {
  transcript: string;
  reply: string;
  model: string;
  transcriberModel: string;
  durationSeconds: number;
  transcriptTruncatedForReply: boolean;
  timings: IntroVideoTimings;
}
