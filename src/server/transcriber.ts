import { access } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { IntroVideoComponentStatus } from "../shared/types.js";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import { minimalChildEnv, runProcess } from "./run-process.js";

// A 15-minute transcript is well under 100 KB of JSON.
const MAX_TRANSCRIBER_STDOUT_BYTES = 2 * 1024 * 1024;

const NOT_INSTALLED = "Speech-to-text is not installed. Run npm run setup:transcriber in the project folder, then select Recheck setup.";

const workerOutputSchema = z.object({
  text: z.string(),
  segmentCount: z.number().int().nonnegative(),
  audioSeconds: z.number().nonnegative(),
  speechSeconds: z.number().nonnegative(),
  elapsedSeconds: z.number().nonnegative()
});

export interface TranscriberOptions {
  model: string;
  beamSize: number;
}

export interface Transcription {
  text: string;
  audioSeconds: number;
  speechSeconds: number;
  elapsedMs: number;
}

function modelMissingReason(model: string): string {
  return `The speech-to-text model ${model} is not downloaded. Run npm run setup:transcriber.`;
}

function modelPath(model: string): string {
  return join(config.transcriberModelDir, model);
}

async function isPresent(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error instanceof Error) return false;
    throw error;
  }
}

/** Filesystem checks only; never starts Python. */
export async function transcriberStatus(): Promise<IntroVideoComponentStatus & { model: string }> {
  const model = config.transcriberModel;
  const [python, script, weights] = await Promise.all([
    isPresent(config.transcriberPython),
    isPresent(config.transcriberScript),
    isPresent(join(modelPath(model), "model.bin"))
  ]);
  if (!python || !script) return { available: false, reason: NOT_INSTALLED, model };
  if (!weights) return { available: false, reason: modelMissingReason(model), model };
  return { available: true, reason: null, model };
}

function failureFor(stderrTail: string, model: string): HttpError {
  const kind = /ERROR_KIND=([a-z_]+)/.exec(stderrTail)?.[1] ?? "failed";
  if (kind === "model_missing") return new HttpError(503, modelMissingReason(model));
  if (kind === "dependency_missing") return new HttpError(503, NOT_INSTALLED);
  if (kind === "audio_unreadable") return new HttpError(400, "The extracted audio could not be read by speech-to-text.");
  return new HttpError(500, "Speech-to-text failed");
}

/** The allowlisted environment plus offline and encoding flags; no secret from .env. */
export function transcriberEnv(): NodeJS.ProcessEnv {
  return minimalChildEnv({
    HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1", PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1"
  });
}

function workerArgs(wavPath: string, options: TranscriberOptions): string[] {
  return [
    config.transcriberScript,
    "--model-dir", modelPath(options.model),
    "--audio", wavPath,
    "--language", "en",
    "--beam-size", String(options.beamSize),
    "--threads", String(config.transcriberThreads)
  ];
}

/**
 * Transcribes a 16 kHz WAV in a child process so a cancel or timeout can kill it.
 * The transcript is returned to the caller only; it is never logged.
 */
export async function transcribeAudio(
  wavPath: string,
  signal?: AbortSignal,
  options: TranscriberOptions = { model: config.transcriberModel, beamSize: config.transcriberBeamSize }
): Promise<Transcription> {
  const started = Date.now();
  const result = await runProcess(config.transcriberPython, workerArgs(wavPath, options), {
    signal,
    timeoutMs: config.transcriberTimeoutMs,
    maxStdoutBytes: MAX_TRANSCRIBER_STDOUT_BYTES,
    env: transcriberEnv()
  }).catch((error: unknown) => {
    // spawn reports a missing interpreter as ENOENT.
    if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") throw new HttpError(503, NOT_INSTALLED);
    throw error;
  });
  if (result.timedOut) {
    throw new HttpError(504, `Transcription timed out after ${Math.ceil(config.transcriberTimeoutMs / 60_000)} minutes.`);
  }
  if (result.exitCode !== 0) throw failureFor(result.stderrTail, options.model);
  const lastLine = result.stdout.trim().split(/\r?\n/).pop() ?? "";
  let parsed: z.infer<typeof workerOutputSchema>;
  try {
    parsed = workerOutputSchema.parse(JSON.parse(lastLine));
  } catch (error) {
    if (error instanceof Error) throw new HttpError(500, "Speech-to-text returned unreadable output");
    throw error;
  }
  return {
    text: parsed.text.trim(),
    audioSeconds: parsed.audioSeconds,
    speechSeconds: parsed.speechSeconds,
    elapsedMs: Date.now() - started
  };
}
