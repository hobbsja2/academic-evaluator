import "dotenv/config";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ffmpegStatic from "ffmpeg-static";
import { z } from "zod";

const defaultLibreOffice = process.platform === "win32"
  ? "C:\\Program Files\\LibreOffice\\program\\soffice.com"
  : "soffice";
const envSchema = z.object({
  DATABASE_URL: z.string().trim().min(1).optional(),
  STUDENT_IDENTITY_KEY: z.string().min(32).optional(),
  OLLAMA_BASE_URL: z.string().url().default("http://127.0.0.1:11434"),
  OLLAMA_MODEL: z.string().trim().min(1).default("qwen3:4b-instruct"),
  // Generation slows to ~3 tokens/s once a long paper fills the context on this
  // hardware, and a full rubric response can approach num_predict (3000 tokens).
  OLLAMA_TIMEOUT_MS: z.coerce.number().int().min(30_000).max(1_800_000).default(1_200_000),
  // Grading context window in tokens. Prompt instructions and rubric use ~5k tokens and
  // the bounded output up to 3k, so 8192 rejected papers longer than about four pages.
  OLLAMA_GRADING_NUM_CTX: z.coerce.number().int().min(8192).max(131_072).default(16_384),
  // Character budget for the student's prior saved feedback injected into the
  // grading prompt. 0 disables injection entirely.
  PRIOR_FEEDBACK_MAX_CHARS: z.coerce.number().int().min(0).max(20_000).default(3_000),
  // Cloud grading backend. Set to "claude" and supply ANTHROPIC_API_KEY to use Claude Haiku.
  GRADING_BACKEND: z.enum(["ollama", "claude"]).default("ollama"),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_MODEL: z.string().trim().min(1).default("claude-haiku-4-5"),
  // Reference check (Claude backend only): per-request timeout for each public
  // catalog lookup, and the most reference entries looked up for one paper.
  // The first connection to Open Library has taken about 9 seconds on this laptop.
  REFERENCE_LOOKUP_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
  REFERENCE_CHECK_MAX_ENTRIES: z.coerce.number().int().min(1).max(60).default(25),
  // Optional contact email sent to Crossref, which gives higher rate limits.
  CROSSREF_MAILTO: z.email().optional(),
  LIBREOFFICE_PATH: z.string().trim().min(1).default(defaultLibreOffice),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  JSON_LIMIT: z.string().trim().min(1).default("1mb"),
  // How often expired courses are purged. The machine sleeps, which suspends the
  // timer and kills the pool's idle connections, so the purge needs both a retry
  // and a shorter re-attempt after a failed sweep rather than waiting a full cycle.
  RETENTION_INTERVAL_MS: z.coerce.number().int().min(60_000).max(86_400_000).default(6 * 60 * 60 * 1000),
  RETENTION_RETRY_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  RETENTION_RETRY_BACKOFF_MS: z.coerce.number().int().min(1_000).max(600_000).default(5_000),
  RETENTION_RECOVERY_DELAY_MS: z.coerce.number().int().min(60_000).max(21_600_000).default(15 * 60 * 1000),
  // Introduction video feedback. Everything below runs on this machine only.
  // Overrides the bundled ffmpeg-static binary.
  FFMPEG_PATH: z.string().trim().min(1).optional(),
  // Python interpreter of the project venv created by npm run setup:transcriber.
  TRANSCRIBER_PYTHON: z.string().trim().min(1).optional(),
  // faster-whisper model name; the pattern keeps it a plain folder name (no path traversal).
  TRANSCRIBER_MODEL: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,40}$/).default("small.en"),
  // Folder holding one sub-folder per downloaded model.
  TRANSCRIBER_MODEL_DIR: z.string().trim().min(1).default("models/whisper"),
  // Beam search width: 1 is fastest, 5 is most accurate.
  TRANSCRIBER_BEAM_SIZE: z.coerce.number().int().min(1).max(5).default(5),
  // CPU threads for speech-to-text; 0 lets the library choose.
  TRANSCRIBER_THREADS: z.coerce.number().int().min(0).max(64).default(0),
  TRANSCRIBER_TIMEOUT_MS: z.coerce.number().int().min(60_000).max(3_600_000).default(900_000),
  FFMPEG_TIMEOUT_MS: z.coerce.number().int().min(10_000).max(1_800_000).default(300_000),
  // Largest accepted upload or SpeedGrader capture, in bytes (default 300 MiB).
  INTRO_VIDEO_MAX_BYTES: z.coerce.number().int().min(1_048_576).max(2_147_483_648).default(314_572_800),
  INTRO_VIDEO_MAX_DURATION_SECONDS: z.coerce.number().int().min(60).max(3_600).default(900),
  // Upper bound on the whole streamed reply call, model load included.
  INTRO_VIDEO_REPLY_TIMEOUT_MS: z.coerce.number().int().min(30_000).max(1_800_000).default(600_000),
  INTRO_VIDEO_NUM_CTX: z.coerce.number().int().min(2_048).max(32_768).default(4_096),
  // Transcript characters placed in the reply prompt (~2.7k tokens at the default).
  INTRO_VIDEO_TRANSCRIPT_PROMPT_CHARS: z.coerce.number().int().min(1_000).max(60_000).default(12_000),
  // How long a SpeedGrader capture waits in a temp folder before it is deleted.
  INTRO_VIDEO_CAPTURE_TTL_MS: z.coerce.number().int().min(60_000).max(7_200_000).default(1_800_000)
});

const parsed = envSchema.parse(process.env);
const ollamaUrl = new URL(parsed.OLLAMA_BASE_URL);
const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
if (!localHosts.has(ollamaUrl.hostname)) {
  throw new Error("OLLAMA_BASE_URL must use a loopback host; cloud model calls are disabled");
}

// Ollama routes models tagged like "gpt-oss:120b-cloud" or "name:cloud" to ollama.com,
// even through the loopback daemon above, so the URL check alone does not keep data local.
const OLLAMA_CLOUD_MODEL_PATTERN = /-cloud|:cloud/;

/**
 * Why this Ollama model tag would send data off this computer, or null for a local tag.
 * Checked per request so a cloud tag refuses only the Ollama features, not the server.
 */
export function ollamaCloudModelProblem(model: string, feature: string): string | null {
  if (!OLLAMA_CLOUD_MODEL_PATTERN.test(model.toLowerCase())) return null;
  return `The configured Ollama model is a cloud model (OLLAMA_MODEL). ${feature} must stay on this computer; set a local model.`;
}

// Relative tool paths resolve against the repository root, not the shell's cwd.
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const defaultVenvPython = process.platform === "win32"
  ? join(".venv", "Scripts", "python.exe")
  : join(".venv", "bin", "python");
const fromRepo = (value: string): string => resolve(repoRoot, value);

export const config = {
  databaseUrl: parsed.DATABASE_URL,
  studentIdentityKey: parsed.STUDENT_IDENTITY_KEY,
  ollamaBaseUrl: ollamaUrl.toString().replace(/\/$/, ""),
  ollamaModel: parsed.OLLAMA_MODEL,
  ollamaTimeoutMs: parsed.OLLAMA_TIMEOUT_MS,
  ollamaGradingNumCtx: parsed.OLLAMA_GRADING_NUM_CTX,
  gradingBackend: parsed.GRADING_BACKEND,
  anthropicApiKey: parsed.ANTHROPIC_API_KEY,
  anthropicModel: parsed.ANTHROPIC_MODEL,
  referenceLookupTimeoutMs: parsed.REFERENCE_LOOKUP_TIMEOUT_MS,
  referenceCheckMaxEntries: parsed.REFERENCE_CHECK_MAX_ENTRIES,
  crossrefMailto: parsed.CROSSREF_MAILTO,
  // Public catalogs queried with the reference entries only, never the paper's body.
  crossrefWorksUrl: "https://api.crossref.org/works",
  openLibrarySearchUrl: "https://openlibrary.org/search.json",
  libreOfficePath: parsed.LIBREOFFICE_PATH,
  port: parsed.PORT,
  jsonLimit: parsed.JSON_LIMIT,
  retentionIntervalMs: parsed.RETENTION_INTERVAL_MS,
  retentionRetryAttempts: parsed.RETENTION_RETRY_ATTEMPTS,
  retentionRetryBackoffMs: parsed.RETENTION_RETRY_BACKOFF_MS,
  retentionRecoveryDelayMs: parsed.RETENTION_RECOVERY_DELAY_MS,
  priorFeedbackMaxChars: parsed.PRIOR_FEEDBACK_MAX_CHARS,
  // How many of the student's most recent saved runs are considered.
  priorFeedbackRunLimit: 5,
  // Claude's context is far larger than the local model's, so it gets more budget.
  priorFeedbackClaudeFactor: 2,
  ffmpegPath: parsed.FFMPEG_PATH ? fromRepo(parsed.FFMPEG_PATH) : ffmpegStatic,
  ffmpegTimeoutMs: parsed.FFMPEG_TIMEOUT_MS,
  transcriberPython: fromRepo(parsed.TRANSCRIBER_PYTHON ?? defaultVenvPython),
  transcriberScript: fromRepo(join("src", "server", "transcriber", "transcribe_audio.py")),
  transcriberModel: parsed.TRANSCRIBER_MODEL,
  transcriberModelDir: fromRepo(parsed.TRANSCRIBER_MODEL_DIR),
  transcriberBeamSize: parsed.TRANSCRIBER_BEAM_SIZE,
  transcriberThreads: parsed.TRANSCRIBER_THREADS,
  transcriberTimeoutMs: parsed.TRANSCRIBER_TIMEOUT_MS,
  introVideoMaxBytes: parsed.INTRO_VIDEO_MAX_BYTES,
  introVideoMaxDurationSeconds: parsed.INTRO_VIDEO_MAX_DURATION_SECONDS,
  introVideoReplyTimeoutMs: parsed.INTRO_VIDEO_REPLY_TIMEOUT_MS,
  introVideoNumCtx: parsed.INTRO_VIDEO_NUM_CTX,
  introVideoTranscriptPromptChars: parsed.INTRO_VIDEO_TRANSCRIPT_PROMPT_CHARS,
  introVideoCaptureTtlMs: parsed.INTRO_VIDEO_CAPTURE_TTL_MS,
  introVideoAcceptedExtensions: [
    ".mp4", ".m4v", ".mov", ".webm", ".mkv", ".avi", ".wmv", ".3gp", ".mpeg", ".mpg",
    ".m4a", ".mp3", ".wav", ".aac", ".ogg", ".oga", ".opus"
  ],
  // A 2-3 sentence reply fits well inside these bounds.
  introVideoReplyMaxTokens: 220,
  introVideoReplyMaxChars: 1200,
  // Fewer recognized words than this is reported as "no speech".
  introVideoMinTranscriptWords: 5,
  introVideoTempPrefix: "cga-intro-video-"
} as const;
