import { useCallback, useEffect, useRef, useState } from "react";
import type { IntroVideoResult, IntroVideoStatus, StagedIntroVideo } from "../shared/types";
import {
  IntroVideoCancelledError, discardStagedIntroVideo, fetchIntroVideoStatus, fetchStagedIntroVideo,
  processStagedVideo, processUploadedVideo
} from "./intro-video-api";
import { CopyButton } from "./CopyButton";
import { interruptedText } from "./interrupted-work";

// Measured on this laptop: a 6:41 video took about 1.5 minutes end to end (small.en, CPU).
const TYPICAL_MINUTES_FOR_LONG_VIDEO = 2;
const FALLBACK_ACCEPT = ".mp4,.m4v,.mov,.webm,.mkv,.avi,.wmv,.3gp,.mpeg,.mpg,.m4a,.mp3,.wav,.aac,.ogg,.oga,.opus";
const NO_COURSE_TEXT = "Select a course in the Grading tab to receive SpeedGrader captures. Upload still works.";

type NoticeInput = { kind: "success" | "error" | "info"; text: string };
type Message = NoticeInput | null;
type Source = "upload" | "capture";
type SetMessage = (message: Message) => void;

interface IntroVideoPanelProps {
  courseId: string;
  courseLabel: string | null;
  onNotice: (notice: NoticeInput) => void;
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

function formatClock(totalSeconds: number): string {
  const whole = Math.max(0, Math.round(totalSeconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : "Unexpected error";
}

function InlineMessage({ message }: { message: Message }) {
  if (!message) return null;
  const isError = message.kind === "error";
  return <small className={isError ? "field-error" : undefined} role={isError ? "alert" : "status"}>{message.text}</small>;
}

function useElapsedSeconds(running: boolean): number {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!running) return undefined;
    const startedAt = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return elapsed;
}

function useSetupStatus(): { status: IntroVideoStatus | null; setupMessage: Message; recheck: (announce: boolean) => Promise<void> } {
  const [status, setStatus] = useState<IntroVideoStatus | null>(null);
  const [setupMessage, setSetupMessage] = useState<Message>(null);
  const recheck = useCallback(async (announce: boolean) => {
    try {
      const next = await fetchIntroVideoStatus();
      setStatus(next);
      if (announce) setSetupMessage(next.ready
        ? { kind: "success", text: "Setup is complete. Videos can be transcribed." }
        : { kind: "error", text: "Setup is still incomplete. Follow the steps above, then recheck." });
      else setSetupMessage(null);
    } catch (error) {
      setSetupMessage({ kind: "error", text: errorText(error) });
    }
  }, []);
  useEffect(() => { void recheck(false); }, [recheck]);
  return { status, setupMessage, recheck };
}

interface StagedCaptureState {
  staged: StagedIntroVideo | null;
  captureMessage: Message;
  setCaptureMessage: SetMessage;
  checkCapture: (targetCourseId: string, announce: boolean) => Promise<void>;
  discard: () => Promise<void>;
}

function useStagedCapture(courseId: string, processing: boolean): StagedCaptureState {
  const [staged, setStaged] = useState<StagedIntroVideo | null>(null);
  const [captureMessage, setCaptureMessage] = useState<Message>(null);
  const courseRef = useRef(courseId);
  courseRef.current = courseId;
  const checkCapture = useCallback(async (targetCourseId: string, announce: boolean) => {
    if (!targetCourseId) {
      setStaged(null);
      if (announce) setCaptureMessage({ kind: "error", text: NO_COURSE_TEXT });
      return;
    }
    try {
      const capture = await fetchStagedIntroVideo(targetCourseId);
      if (courseRef.current !== targetCourseId) return;
      setStaged(capture);
      if (announce) setCaptureMessage(capture
        ? { kind: "success", text: "Captured video ready." }
        : { kind: "info", text: "No captured video is waiting. In SpeedGrader, open the extension, choose Introduction video only, and select Capture and import." });
    } catch (error) {
      if (announce) setCaptureMessage({ kind: "error", text: errorText(error) });
    }
  }, []);
  useEffect(() => {
    setCaptureMessage(null);
    void checkCapture(courseId, false);
  }, [courseId, checkCapture]);
  useEffect(() => {
    if (processing) return undefined;
    const onFocus = (): void => { void checkCapture(courseRef.current, false); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [processing, checkCapture]);
  const discard = useCallback(async () => {
    try {
      await discardStagedIntroVideo(courseRef.current);
      setStaged(null);
      setCaptureMessage({ kind: "info", text: "Captured video discarded." });
    } catch (error) {
      setCaptureMessage({ kind: "error", text: errorText(error) });
    }
  }, []);
  return { staged, captureMessage, setCaptureMessage, checkCapture, discard };
}

interface ProcessingState {
  processing: boolean;
  activeSource: Source | null;
  result: IntroVideoResult | null;
  reply: string;
  setReply: (value: string) => void;
  start: (source: Source, work: (signal: AbortSignal) => Promise<IntroVideoResult>, setMessage: SetMessage) => Promise<void>;
  cancel: () => void;
  clear: () => void;
}

function useVideoProcessing(onNotice: (notice: NoticeInput) => void): ProcessingState {
  const [activeSource, setActiveSource] = useState<Source | null>(null);
  const [result, setResult] = useState<IntroVideoResult | null>(null);
  const [reply, setReply] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  const start = useCallback(async (source: Source, work: (signal: AbortSignal) => Promise<IntroVideoResult>, setMessage: SetMessage) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setActiveSource(source); setMessage(null); setResult(null); setReply("");
    try {
      const next = await work(controller.signal);
      setResult(next); setReply(next.reply);
      const text = `Transcribed and drafted in ${formatClock(next.timings.totalMs / 1000)}. Review the reply before posting.`;
      setMessage({ kind: "success", text });
      onNotice({ kind: "success", text });
    } catch (error) {
      if (error instanceof IntroVideoCancelledError) {
        setMessage({ kind: "info", text: "Cancelled." });
      } else {
        const text = interruptedText(source === "upload" ? "intro-video-upload" : "intro-video-capture", error) ?? errorText(error);
        setMessage({ kind: "error", text });
        onNotice({ kind: "error", text: `Introduction video: ${text}` });
      }
    } finally {
      abortRef.current = null;
      setActiveSource(null);
    }
  }, [onNotice]);
  const cancel = useCallback(() => abortRef.current?.abort(), []);
  const clear = useCallback(() => { setResult(null); setReply(""); }, []);
  return { processing: activeSource !== null, activeSource, result, reply, setReply, start, cancel, clear };
}

function SetupNotice({ status, message, onRecheck }: { status: IntroVideoStatus | null; message: Message; onRecheck: () => void }) {
  if ((!status || status.ready) && !message) return null;
  const reasons = status ? [
    status.ffmpeg.reason,
    status.transcriber.reason,
    status.ollama.available ? null : "Local Ollama service is unavailable. Start Ollama.",
    status.ollama.available && !status.ollama.modelAvailable ? `The local Ollama model ${status.ollama.model} is not available.` : null
  ].filter((reason): reason is string => Boolean(reason)) : [];
  return (
    <div className="intro-video-setup">
      {reasons.length > 0 && <><p className="warning-text">Video transcription is not ready on this computer:</p>
        <ul>{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></>}
      <div className="button-row">
        <button type="button" className="secondary" onClick={onRecheck}>Recheck setup</button>
        <InlineMessage message={message} />
      </div>
    </div>
  );
}

interface CaptureControlsProps {
  courseId: string;
  courseLabel: string | null;
  staged: StagedIntroVideo | null;
  processing: boolean;
  message: Message;
  onCheck: () => void;
  onProcess: () => void;
  onDiscard: () => void;
}

function CaptureControls({ courseId, courseLabel, staged, processing, message, onCheck, onProcess, onDiscard }: CaptureControlsProps) {
  return (
    <div className="intro-video-block">
      <h3>From SpeedGrader</h3>
      <p className="scoring-note">In SpeedGrader, open the extension, choose <strong>Introduction video only</strong>, select Capture and import, then come back here{courseLabel ? ` (captures go to ${courseLabel})` : ""}.</p>
      {staged && <p className="model-chip">
        Captured video ready · {formatMegabytes(staged.bytes)}{staged.durationSeconds !== null ? ` · ${formatClock(staged.durationSeconds)}` : ""} · expires {new Date(staged.expiresAt).toLocaleTimeString()}
      </p>}
      <div className="button-row">
        <button type="button" className="secondary" disabled={!courseId || processing} onClick={onCheck}>Check for captured video</button>
        {staged && <button type="button" className="primary" disabled={processing} onClick={onProcess}>Transcribe and draft reply</button>}
        {staged && <button type="button" className="secondary" disabled={processing} onClick={onDiscard}>Discard</button>}
      </div>
      {!courseId && <small>{NO_COURSE_TEXT}</small>}
      <InlineMessage message={message} />
    </div>
  );
}

interface UploadControlsProps {
  status: IntroVideoStatus | null;
  file: File | null;
  processing: boolean;
  message: Message;
  onFile: (file: File | null) => void;
  onProcess: () => void;
}

function UploadControls({ status, file, processing, message, onFile, onProcess }: UploadControlsProps) {
  const accept = `video/*,audio/*,${status ? status.acceptedExtensions.join(",") : FALLBACK_ACCEPT}`;
  return (
    <div className="intro-video-block">
      <h3>Upload video</h3>
      <label htmlFor="intro-video-file">Video or audio file{status ? ` (up to ${formatMegabytes(status.maxBytes)}, ${Math.round(status.maxDurationSeconds / 60)} minutes)` : ""}</label>
      <input id="intro-video-file" type="file" accept={accept} disabled={processing}
        onChange={(event) => onFile(event.target.files?.[0] ?? null)} />
      {file && <small>Selected file: {formatMegabytes(file.size)}</small>}
      <div className="button-row">
        <button type="button" className="primary" disabled={processing} onClick={onProcess}>Transcribe uploaded video</button>
      </div>
      <InlineMessage message={message} />
    </div>
  );
}

function ProcessingStatus({ elapsed, onCancel }: { elapsed: number; onCancel: () => void }) {
  return (
    <div className="intro-video-progress">
      <progress aria-label="Transcribing the video" />
      <p role="status" aria-live="polite">
        Transcribing and drafting locally… {formatClock(elapsed)} elapsed. A 5–8 minute video usually takes about {TYPICAL_MINUTES_FOR_LONG_VIDEO} minutes; you can keep working in other tabs of this app.
      </p>
      <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
    </div>
  );
}

function ReplyResult({ result, reply, onReply, onClear }: { result: IntroVideoResult; reply: string; onReply: (value: string) => void; onClear: () => void }) {
  const [copyMessage, setCopyMessage] = useState<Message>(null);
  async function copyReply(): Promise<boolean> {
    const text = reply.trim();
    if (!text) { setCopyMessage({ kind: "error", text: "The reply is empty. Type a reply before copying." }); return false; }
    try { await navigator.clipboard.writeText(text); setCopyMessage({ kind: "success", text: "Reply copied." }); return true; }
    catch { setCopyMessage({ kind: "error", text: "Clipboard access was blocked. Select and copy the reply manually." }); return false; }
  }
  const { timings } = result;
  return (
    <div className="discussion-reply">
      <div className="results-title"><div><p className="eyebrow">Draft — review before posting</p><h3>Suggested reply</h3></div><span className="model-chip">Model: {result.model}</span></div>
      <label htmlFor="intro-video-reply">Reply to the student</label>
      <textarea id="intro-video-reply" rows={4} maxLength={2000} value={reply} onChange={(event) => onReply(event.target.value)} />
      <div className="button-row">
        <CopyButton label="Copy reply" onCopy={copyReply} />
        <button type="button" className="secondary" onClick={onClear}>Clear</button>
        <InlineMessage message={copyMessage} />
      </div>
      <details className="transcript-details">
        <summary>Show transcript</summary>
        <textarea id="intro-video-transcript" readOnly rows={10} value={result.transcript} aria-label="Automatic transcript" />
      </details>
      <small>
        {formatClock(result.durationSeconds)} video · audio {formatClock(timings.extractMs / 1000)} · speech-to-text ({result.transcriberModel}) {formatClock(timings.transcribeMs / 1000)} · reply {formatClock(timings.replyMs / 1000)}.
        {result.transcriptTruncatedForReply && " The transcript was long, so only its first part was used for the reply."}
        {" "}The transcript is automatic and may contain errors. Nothing is stored; it disappears when you clear it or reload.
      </small>
    </div>
  );
}

/** Discussions tab: local transcription of a student's introduction video and a short draft reply. */
export function IntroVideoPanel({ courseId, courseLabel, onNotice }: IntroVideoPanelProps) {
  const { status, setupMessage, recheck } = useSetupStatus();
  const processor = useVideoProcessing(onNotice);
  const capture = useStagedCapture(courseId, processor.processing);
  const elapsed = useElapsedSeconds(processor.processing);
  const [file, setFile] = useState<File | null>(null);
  const [uploadMessage, setUploadMessage] = useState<Message>(null);

  function tooLargeMessage(candidate: File | null): Message {
    if (!candidate || !status || candidate.size <= status.maxBytes) return null;
    return { kind: "error", text: `This file is larger than the ${formatMegabytes(status.maxBytes)} limit (INTRO_VIDEO_MAX_BYTES). Choose a smaller file.` };
  }

  function chooseFile(next: File | null): void {
    setFile(next);
    setUploadMessage(tooLargeMessage(next));
  }

  function transcribeUpload(): void {
    if (!file) { setUploadMessage({ kind: "error", text: "Choose a video file first." }); return; }
    const sizeError = tooLargeMessage(file);
    if (sizeError) { setUploadMessage(sizeError); return; }
    void processor.start("upload", (signal) => processUploadedVideo(file, signal), setUploadMessage);
  }

  function transcribeCapture(): void {
    const target = courseId;
    void processor.start("capture", (signal) => processStagedVideo(target, signal), capture.setCaptureMessage)
      .then(() => capture.checkCapture(target, false));
  }

  return (
    <section className="panel" aria-labelledby="intro-video-heading">
      <div className="section-heading">
        <div><span className="step">V</span><h2 id="intro-video-heading">Introduction video</h2></div>
        <p>Transcribed on this computer and answered with a 2–3 sentence draft reply. Nothing is sent to the cloud or stored.</p>
      </div>
      <SetupNotice status={status} message={setupMessage} onRecheck={() => void recheck(true)} />
      <div className="two-column">
        <CaptureControls courseId={courseId} courseLabel={courseLabel} staged={capture.staged} processing={processor.processing}
          message={capture.captureMessage} onCheck={() => void capture.checkCapture(courseId, true)}
          onProcess={transcribeCapture} onDiscard={() => void capture.discard()} />
        <UploadControls status={status} file={file} processing={processor.processing} message={uploadMessage}
          onFile={chooseFile} onProcess={transcribeUpload} />
      </div>
      {processor.processing && <ProcessingStatus elapsed={elapsed} onCancel={processor.cancel} />}
      {processor.result && <ReplyResult result={processor.result} reply={processor.reply} onReply={processor.setReply} onClear={processor.clear} />}
    </section>
  );
}
