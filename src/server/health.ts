import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Router } from "express";
import { config } from "./config.js";
import { databaseConfigured, databaseConnected } from "./db.js";
import { ollamaStatus } from "./grading.js";
import { ffmpegStatus } from "./media-tools.js";
import { retentionStatus } from "./retention.js";
import { transcriberStatus } from "./transcriber.js";

const run = promisify(execFile);
const router = Router();

export async function libreOfficeStatus(): Promise<{ available: boolean; version: string | null }> {
  try {
    const { stdout, stderr } = await run(config.libreOfficePath, ["--version"], {
      timeout: 5000, windowsHide: true, maxBuffer: 64 * 1024
    });
    const version = `${stdout}${stderr}`.trim().split(/\r?\n/, 1)[0] || null;
    return { available: true, version };
  } catch {
    return { available: false, version: null };
  }
}

router.get("/", async (_request, response) => {
  try {
    const [connected, ollama, libreOffice, ffmpeg, transcriber] = await Promise.all([
      databaseConnected(), ollamaStatus(), libreOfficeStatus(), ffmpegStatus(), transcriberStatus()
    ]);
    response.json({
      status: "ok",
      database: { configured: databaseConfigured(), connected },
      ollama,
      libreOffice,
      // Filesystem checks only; nothing is started.
      introVideo: { ffmpeg: ffmpeg.available, transcriber: transcriber.available, model: transcriber.model },
      // Timestamps, a failure count and an error name only — no course or student data.
      retention: retentionStatus()
    });
  } catch (error) {
    throw error;
  }
});

export const healthRouter = router;
