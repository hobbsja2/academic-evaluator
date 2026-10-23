import { join } from "node:path";
import type { IntroVideoResult, IntroVideoSourceKind, IntroVideoStatus } from "../shared/types.js";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import { ollamaStatus } from "./grading.js";
import { assertLocalReplyTarget, generateIntroReply } from "./intro-video-reply.js";
import { writeStructuredLog } from "./logger.js";
import { extractAudio, ffmpegStatus, probeMedia, type MediaProbe } from "./media-tools.js";
import { transcribeAudio, transcriberStatus } from "./transcriber.js";

const BUSY_MESSAGE = "Another video is being transcribed. Wait for it to finish, then try again.";

type Stage = "probe" | "extract" | "transcribe" | "reply";

export interface PipelineInput {
  filePath: string;
  workDir: string;
  bytes: number;
  source: IntroVideoSourceKind;
}

let pipelineBusy = false;

export async function introVideoStatus(): Promise<IntroVideoStatus> {
  const [ffmpeg, transcriber, ollama] = await Promise.all([ffmpegStatus(), transcriberStatus(), ollamaStatus()]);
  return {
    ready: ffmpeg.available && transcriber.available && ollama.available && ollama.modelAvailable,
    ffmpeg,
    transcriber,
    ollama,
    maxBytes: config.introVideoMaxBytes,
    maxDurationSeconds: config.introVideoMaxDurationSeconds,
    acceptedExtensions: [...config.introVideoAcceptedExtensions],
    captureTtlMinutes: Math.round(config.introVideoCaptureTtlMs / 60_000)
  };
}

/** Throws 503 with the first missing component's setup instruction. */
export async function assertPipelineReady(): Promise<void> {
  // Refuse a cloud-routed Ollama target before any upload is read or transcribed.
  assertLocalReplyTarget();
  const status = await introVideoStatus();
  if (!status.ffmpeg.available) throw new HttpError(503, status.ffmpeg.reason ?? "ffmpeg is unavailable");
  if (!status.transcriber.available) throw new HttpError(503, status.transcriber.reason ?? "Speech-to-text is unavailable");
  if (!status.ollama.available) throw new HttpError(503, "Local Ollama service is unavailable. Start Ollama and try again.");
  if (!status.ollama.modelAvailable) {
    throw new HttpError(503, `The local Ollama model ${status.ollama.model} is not available. Start Ollama and pull the model.`);
  }
}

export function assertPipelineIdle(): void {
  if (pipelineBusy) throw new HttpError(409, BUSY_MESSAGE);
}

/** Holds the one-video-at-a-time slot. release() is idempotent. */
export interface PipelineLease {
  release(): void;
}

/**
 * Takes the pipeline slot synchronously, or throws 409. Taking it before any await
 * lets a route claim the slot before it removes a staged capture.
 */
export function acquirePipeline(): PipelineLease {
  assertPipelineIdle();
  pipelineBusy = true;
  let released = false;
  return {
    release(): void {
      if (released) return;
      released = true;
      pipelineBusy = false;
    }
  };
}

function formatDuration(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

function tooLong(seconds: number): HttpError {
  const limitMinutes = Math.round(config.introVideoMaxDurationSeconds / 60);
  return new HttpError(413, `This video is ${formatDuration(seconds)} long; the limit is ${limitMinutes} minutes.`);
}

/** Rejects media the pipeline cannot use. Shared by upload and capture staging. */
export function assertUsableMedia(probe: MediaProbe): void {
  if (!probe.hasAudio) throw new HttpError(422, "This video has no audio track, so there is nothing to transcribe.");
  if (probe.durationSeconds !== null && probe.durationSeconds > config.introVideoMaxDurationSeconds) {
    throw tooLong(probe.durationSeconds);
  }
}

function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function countSentences(text: string): number {
  return text.split(/(?<=[.!?])\s+/).filter((part) => part.trim()).length;
}

interface StageClock {
  stage: Stage;
  timings: Record<Stage, number>;
  run<T>(stage: Stage, work: () => Promise<T>): Promise<T>;
}

function stageClock(): StageClock {
  const clock: StageClock = {
    stage: "probe",
    timings: { probe: 0, extract: 0, transcribe: 0, reply: 0 },
    async run<T>(stage: Stage, work: () => Promise<T>): Promise<T> {
      clock.stage = stage;
      const started = Date.now();
      const result = await work();
      clock.timings[stage] = Date.now() - started;
      writeStructuredLog("info", "intro_video_stage_done", { stage, ms: clock.timings[stage] });
      return result;
    }
  };
  return clock;
}

async function runStages(input: PipelineInput, clock: StageClock, signal: AbortSignal): Promise<IntroVideoResult> {
  const startedAt = Date.now();
  const probe = await clock.run("probe", () => probeMedia(input.filePath, signal));
  assertUsableMedia(probe);
  const wavPath = join(input.workDir, "audio.wav");
  const { audioSeconds } = await clock.run("extract", () => extractAudio(input.filePath, wavPath, signal));
  if (probe.durationSeconds === null && audioSeconds >= config.introVideoMaxDurationSeconds) throw tooLong(audioSeconds);
  const transcription = await clock.run("transcribe", () => transcribeAudio(wavPath, signal));
  if (countWords(transcription.text) < config.introVideoMinTranscriptWords) {
    throw new HttpError(422, "No speech was detected in this video's audio.");
  }
  const reply = await clock.run("reply", () => generateIntroReply(transcription.text, signal));
  const { probe: probeMs, extract: extractMs, transcribe: transcribeMs, reply: replyMs } = clock.timings;
  const durationSeconds = Math.round((probe.durationSeconds ?? audioSeconds) * 10) / 10;
  writeStructuredLog("info", "intro_video_processed", {
    source: input.source, bytes: input.bytes, durationSeconds,
    transcriptWords: countWords(transcription.text), transcriptChars: transcription.text.length,
    replyChars: reply.reply.length, replySentences: countSentences(reply.reply),
    probeMs, extractMs, transcribeMs, replyMs, totalMs: Date.now() - startedAt
  });
  return {
    transcript: transcription.text, reply: reply.reply, model: config.ollamaModel,
    transcriberModel: config.transcriberModel, durationSeconds,
    transcriptTruncatedForReply: reply.truncated,
    timings: { probeMs, extractMs, transcribeMs, replyMs, totalMs: Date.now() - startedAt }
  };
}

/**
 * Probe → extract audio → transcribe → draft reply, one video at a time.
 * Logs carry counts and timings only: no transcript, reply, name, or path.
 */
export async function runIntroVideoPipeline(
  input: PipelineInput, signal: AbortSignal, heldLease?: PipelineLease
): Promise<IntroVideoResult> {
  const lease = heldLease ?? acquirePipeline();
  const clock = stageClock();
  const startedAt = Date.now();
  try {
    return await runStages(input, clock, signal);
  } catch (error) {
    if (signal.aborted) {
      writeStructuredLog("info", "intro_video_cancelled", { source: input.source, stage: clock.stage, elapsedMs: Date.now() - startedAt });
    } else {
      const status = error instanceof HttpError ? error.status : 500;
      writeStructuredLog(status >= 500 ? "error" : "info", "intro_video_failed", {
        source: input.source, stage: clock.stage, status,
        errorName: error instanceof Error ? error.name : typeof error
      });
    }
    throw error;
  } finally {
    lease.release();
  }
}
