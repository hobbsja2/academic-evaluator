import { extname, join } from "node:path";
import { Router, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "./config.js";
import { requireActiveCourseSelection } from "./courses.js";
import { HttpError } from "./errors.js";
import {
  acquirePipeline, assertPipelineIdle, assertPipelineReady, assertUsableMedia, introVideoStatus, runIntroVideoPipeline
} from "./intro-video-pipeline.js";
import {
  createWorkDir, discardCapture, peekCapture, removeWorkDir, stageCapture, takeCapture, type StagedCapture
} from "./intro-video-staging.js";
import { probeMedia } from "./media-tools.js";

// Browsers sometimes send a generic or missing extension; the MIME type is the fallback.
const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "video/mp4": ".mp4", "video/x-m4v": ".m4v", "video/quicktime": ".mov", "video/webm": ".webm",
  "video/x-matroska": ".mkv", "video/x-msvideo": ".avi", "video/x-ms-wmv": ".wmv", "video/3gpp": ".3gp",
  "video/mpeg": ".mpeg", "audio/mp4": ".m4a", "audio/x-m4a": ".m4a", "audio/mpeg": ".mp3",
  "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav", "audio/aac": ".aac",
  "audio/ogg": ".ogg", "audio/opus": ".opus", "audio/webm": ".webm"
};
const SAFE_CONTENT_TYPE = /^[a-z]+\/[a-z0-9.+-]{1,60}$/;
const EXPIRED_CAPTURE = "The captured video has expired or was already processed. Capture it again in SpeedGrader.";

const courseQuerySchema = z.object({ courseId: z.string().uuid() });
const captureQuerySchema = z.object({ selectedCourseToken: z.string().uuid() });
const captureFieldsSchema = z.object({
  sourceKind: z.enum(["media-object", "media-attachment", "file", "direct", "studio"]).catch("direct")
}).catch({ sourceKind: "direct" });

interface ReceivedVideo {
  path: string;
  bytes: number;
  contentType: string;
}

function chooseExtension(file: Express.Multer.File): string | null {
  const fromName = extname(file.originalname).toLowerCase();
  const accepted: readonly string[] = config.introVideoAcceptedExtensions;
  if (accepted.includes(fromName)) return fromName;
  return MIME_EXTENSIONS[file.mimetype.toLowerCase()] ?? null;
}

function unsupportedType(): HttpError {
  return new HttpError(415, `Only video or audio files are accepted (${config.introVideoAcceptedExtensions.join(", ")}).`);
}

function mapUploadError(error: unknown): unknown {
  if (!(error instanceof multer.MulterError)) return error;
  if (error.code === "LIMIT_FILE_SIZE") {
    const limitMb = Math.round(config.introVideoMaxBytes / 1_048_576);
    return new HttpError(413, `This video is larger than the ${limitMb} MB limit (INTRO_VIDEO_MAX_BYTES).`);
  }
  return new HttpError(400, "Invalid upload. Send one file in a multipart field named \"video\".");
}

/** Streams the multipart "video" field to input<ext> inside workDir. The original name is never used in a path. */
function receiveVideo(request: Request, response: Response, workDir: string): Promise<ReceivedVideo> {
  const upload = multer({
    storage: multer.diskStorage({
      destination: workDir,
      filename: (_request, file, callback) => callback(null, `input${chooseExtension(file) ?? ".bin"}`)
    }),
    limits: { fileSize: config.introVideoMaxBytes, files: 1, fields: 4, fieldSize: 256 },
    // Synchronous on purpose: an async filter races the size limit in multer.
    fileFilter: (_request, file, callback) => {
      if (chooseExtension(file)) callback(null, true);
      else callback(unsupportedType());
    }
  }).single("video");
  return new Promise<ReceivedVideo>((resolveUpload, rejectUpload) => {
    upload(request, response, (error: unknown) => {
      if (error) {
        rejectUpload(mapUploadError(error));
        return;
      }
      const file = request.file;
      if (!file) {
        rejectUpload(new HttpError(400, "A multipart field named \"video\" is required"));
        return;
      }
      const contentType = SAFE_CONTENT_TYPE.test(file.mimetype) ? file.mimetype : "application/octet-stream";
      resolveUpload({ path: join(workDir, file.filename), bytes: file.size, contentType });
    });
  });
}

/** Aborts long work (ffmpeg, transcriber, Ollama) when the browser goes away. */
function abortOnDisconnect(response: Response): AbortController {
  const controller = new AbortController();
  response.on("close", () => {
    if (!response.writableFinished) controller.abort();
  });
  return controller;
}

const router = Router();

router.get("/status", async (_request, response) => {
  response.set("Cache-Control", "no-store").json(await introVideoStatus());
});

router.post("/", async (request, response) => {
  await assertPipelineReady();
  assertPipelineIdle();
  const controller = abortOnDisconnect(response);
  const workDir = await createWorkDir();
  try {
    const video = await receiveVideo(request, response, workDir);
    const result = await runIntroVideoPipeline(
      { filePath: video.path, workDir, bytes: video.bytes, source: "upload" }, controller.signal);
    response.set("Cache-Control", "no-store").json(result);
  } catch (error) {
    // The browser left; there is nobody to answer.
    if (controller.signal.aborted) return;
    throw error;
  } finally {
    await removeWorkDir(workDir);
  }
});

router.post("/capture", async (request, response) => {
  const { selectedCourseToken } = captureQuerySchema.parse(request.query);
  // Checked before any byte of the body is read.
  const course = requireActiveCourseSelection(selectedCourseToken);
  const controller = abortOnDisconnect(response);
  const workDir = await createWorkDir();
  let kept = false;
  try {
    const video = await receiveVideo(request, response, workDir);
    const probe = await probeMedia(video.path, controller.signal);
    assertUsableMedia(probe);
    const { sourceKind } = captureFieldsSchema.parse(request.body);
    const expiresAtMs = Date.now() + config.introVideoCaptureTtlMs;
    await stageCapture(course.id, {
      workDir, filePath: video.path, bytes: video.bytes, durationSeconds: probe.durationSeconds,
      contentType: video.contentType, sourceKind, capturedAt: new Date().toISOString(), expiresAtMs
    });
    kept = true;
    response.set("Cache-Control", "no-store").status(201).json({
      staged: true,
      expiresInMinutes: Math.round(config.introVideoCaptureTtlMs / 60_000),
      course: { code: course.code, section: course.section, term: course.term },
      bytes: video.bytes,
      durationSeconds: probe.durationSeconds
    });
  } catch (error) {
    if (controller.signal.aborted) return;
    throw error;
  } finally {
    if (!kept) await removeWorkDir(workDir);
  }
});

router.get("/capture", async (request, response) => {
  const { courseId } = courseQuerySchema.parse(request.query);
  response.set("Cache-Control", "no-store").json({ capture: await peekCapture(courseId) });
});

router.delete("/capture", async (request, response) => {
  const { courseId } = courseQuerySchema.parse(request.query);
  await discardCapture(courseId);
  response.status(204).end();
});

router.post("/capture/process", async (request, response) => {
  const { courseId } = courseQuerySchema.parse(request.body);
  // Readiness comes first and the pipeline slot is held before the capture is taken,
  // so a 503 or 409 always leaves the capture staged.
  await assertPipelineReady();
  const lease = acquirePipeline();
  let capture: StagedCapture | null;
  try {
    capture = await takeCapture(courseId);
  } catch (error) {
    lease.release();
    throw error;
  }
  if (!capture) {
    lease.release();
    throw new HttpError(404, EXPIRED_CAPTURE);
  }
  const controller = abortOnDisconnect(response);
  try {
    const result = await runIntroVideoPipeline(
      { filePath: capture.filePath, workDir: capture.workDir, bytes: capture.bytes, source: capture.sourceKind },
      controller.signal, lease);
    response.set("Cache-Control", "no-store").json(result);
  } catch (error) {
    if (controller.signal.aborted) return;
    throw error;
  } finally {
    await removeWorkDir(capture.workDir);
  }
});

export const introVideoRouter = router;
