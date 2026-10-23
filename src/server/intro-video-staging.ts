import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IntroVideoSourceKind, StagedIntroVideo } from "../shared/types.js";
import { config } from "./config.js";
import { writeStructuredLog } from "./logger.js";

const PRUNE_INTERVAL_MS = 60_000;

/** A SpeedGrader capture waiting in its own temp folder. Never written anywhere else. */
export interface StagedCapture {
  workDir: string;
  filePath: string;
  bytes: number;
  durationSeconds: number | null;
  contentType: string;
  sourceKind: IntroVideoSourceKind;
  capturedAt: string;
  expiresAtMs: number;
}

const stagedCaptures = new Map<string, StagedCapture>();

export async function createWorkDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), config.introVideoTempPrefix));
}

/** Deletes a work folder. A failure is logged (no path) and never rethrown. */
export async function removeWorkDir(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    writeStructuredLog("error", "intro_video_cleanup_failed", {
      errorName: error instanceof Error ? error.name : typeof error
    });
  }
}

export async function stageCapture(courseId: string, capture: StagedCapture): Promise<void> {
  const previous = stagedCaptures.get(courseId);
  stagedCaptures.set(courseId, capture);
  if (previous) await removeWorkDir(previous.workDir);
}

function toMetadata(capture: StagedCapture): StagedIntroVideo {
  return {
    bytes: capture.bytes,
    durationSeconds: capture.durationSeconds,
    contentType: capture.contentType,
    sourceKind: capture.sourceKind,
    capturedAt: capture.capturedAt,
    expiresAt: new Date(capture.expiresAtMs).toISOString()
  };
}

export async function peekCapture(courseId: string): Promise<StagedIntroVideo | null> {
  await pruneExpiredCaptures();
  const capture = stagedCaptures.get(courseId);
  return capture ? toMetadata(capture) : null;
}

/** Removes the capture from the map; the caller owns and must delete its folder. */
export async function takeCapture(courseId: string): Promise<StagedCapture | null> {
  await pruneExpiredCaptures();
  const capture = stagedCaptures.get(courseId) ?? null;
  stagedCaptures.delete(courseId);
  return capture;
}

export async function discardCapture(courseId: string): Promise<void> {
  const capture = stagedCaptures.get(courseId);
  stagedCaptures.delete(courseId);
  if (capture) await removeWorkDir(capture.workDir);
}

export async function pruneExpiredCaptures(): Promise<number> {
  const now = Date.now();
  const expired: StagedCapture[] = [];
  for (const [courseId, capture] of stagedCaptures) {
    if (capture.expiresAtMs > now) continue;
    stagedCaptures.delete(courseId);
    expired.push(capture);
  }
  await Promise.all(expired.map((capture) => removeWorkDir(capture.workDir)));
  return expired.length;
}

/** Startup sweep: the map is empty then, so every matching temp folder is a leftover. */
export async function sweepStaleWorkDirs(): Promise<void> {
  try {
    const entries = await readdir(tmpdir(), { withFileTypes: true });
    const stale = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(config.introVideoTempPrefix));
    await Promise.all(stale.map((entry) => removeWorkDir(join(tmpdir(), entry.name))));
    writeStructuredLog("info", "intro_video_temp_swept", { count: stale.length });
  } catch (error) {
    writeStructuredLog("error", "intro_video_temp_sweep_failed", {
      errorName: error instanceof Error ? error.name : typeof error
    });
  }
}

const pruneTimer = setInterval(() => {
  void pruneExpiredCaptures().then((count) => {
    if (count) writeStructuredLog("info", "intro_video_capture_expired", { count });
  });
}, PRUNE_INTERVAL_MS);
pruneTimer.unref();
