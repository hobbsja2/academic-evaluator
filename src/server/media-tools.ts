import { access, stat } from "node:fs/promises";
import type { IntroVideoComponentStatus } from "../shared/types.js";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import { runProcess } from "./run-process.js";

// ffmpeg -i prints stream metadata to stderr; phone videos can carry a lot of it.
const PROBE_STDERR_BYTES = 256 * 1024;
const PROBE_TIMEOUT_MS = 30_000;
// 16 kHz mono 16-bit PCM: 32,000 bytes per second after a 44-byte WAV header.
const WAV_HEADER_BYTES = 44;
const WAV_BYTES_PER_SECOND = 32_000;
// Uploaded files are read from local disk only; no network, pipe or nested protocols.
const INPUT_PROTOCOL_ARGS: readonly string[] = ["-protocol_whitelist", "file"];
// Playlist and list demuxers open other files named inside the upload, so they are refused.
const REJECTED_INPUT_FORMATS: ReadonlySet<string> = new Set(["hls", "applehttp", "concat", "dash", "webm_dash_manifest"]);
const PLAYLIST_REJECTED = "This file type is not accepted. Upload the video or audio file itself, not a playlist.";

export interface MediaProbe {
  durationSeconds: number | null;
  hasAudio: boolean;
}

export function ffmpegPath(): string | null {
  return config.ffmpegPath ?? null;
}

function requireFfmpeg(): string {
  const path = ffmpegPath();
  if (!path) throw new HttpError(503, "The bundled ffmpeg binary is missing. Run npm install in the project folder.");
  return path;
}

export async function ffmpegStatus(): Promise<IntroVideoComponentStatus> {
  const path = ffmpegPath();
  const missing = { available: false, reason: "The bundled ffmpeg binary is missing. Run npm install in the project folder." };
  if (!path) return missing;
  try {
    await access(path);
    return { available: true, reason: null };
  } catch (error) {
    if (error instanceof Error) return missing;
    throw error;
  }
}

function parseDuration(stderr: string): number | null {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

/** Demuxer names ffmpeg chose, from "Input #0, mov,mp4,m4a, from '...'". */
function inputFormats(stderr: string): string[] {
  const match = /Input #0, ([^\n]+?), from /.exec(stderr);
  return match ? match[1].split(",").map((name) => name.trim().toLowerCase()) : [];
}

/** Reads duration and whether an audio stream exists, without decoding. Refuses playlist formats. */
export async function probeMedia(path: string, signal?: AbortSignal): Promise<MediaProbe> {
  const args = ["-hide_banner", "-nostdin", ...INPUT_PROTOCOL_ARGS, "-i", path];
  const result = await runProcess(requireFfmpeg(), args, {
    signal, timeoutMs: PROBE_TIMEOUT_MS, maxStdoutBytes: 64 * 1024, stderrTailBytes: PROBE_STDERR_BYTES
  });
  if (result.timedOut) throw new HttpError(504, "Reading the video's details timed out.");
  const stderr = result.stderrTail;
  if (inputFormats(stderr).some((name) => REJECTED_INPUT_FORMATS.has(name))) throw new HttpError(400, PLAYLIST_REJECTED);
  if (!stderr.includes("Input #0") || stderr.includes("Invalid data found")) {
    throw new HttpError(400, "This file could not be read as a video or audio file.");
  }
  return { durationSeconds: parseDuration(stderr), hasAudio: /Stream #\d+:\d+[^\n]*: Audio:/.test(stderr) };
}

/**
 * Writes the first audio track as 16 kHz mono 16-bit WAV, the transcriber's input format.
 * Callers must run probeMedia on the same file first: it is what refuses playlist formats.
 */
export async function extractAudio(input: string, output: string, signal?: AbortSignal): Promise<{ audioSeconds: number }> {
  const args = [
    "-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...INPUT_PROTOCOL_ARGS, "-i", input,
    "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le",
    "-t", String(config.introVideoMaxDurationSeconds + 1), output
  ];
  const result = await runProcess(requireFfmpeg(), args, {
    signal, timeoutMs: config.ffmpegTimeoutMs, maxStdoutBytes: 64 * 1024
  });
  if (result.timedOut) {
    throw new HttpError(504, `Audio extraction timed out after ${Math.ceil(config.ffmpegTimeoutMs / 60_000)} minutes.`);
  }
  if (result.exitCode !== 0) throw new HttpError(422, "The audio track could not be extracted from this video.");
  const { size } = await stat(output);
  return { audioSeconds: Math.max(0, size - WAV_HEADER_BYTES) / WAV_BYTES_PER_SECOND };
}
