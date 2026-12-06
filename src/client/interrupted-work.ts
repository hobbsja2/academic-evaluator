import { useCallback, useState } from "react";
import { ServiceUnavailableError } from "./api-client";

/** Requests whose result can be lost when the local service stops mid-request. */
export type InterruptibleAction =
  | "grading"
  | "save-run"
  | "save-criterion"
  | "discussion"
  | "grading-policy"
  | "directions"
  | "announcement"
  | "announcement-profile"
  | "intro-video-upload"
  | "intro-video-capture";

const INTERRUPTED_TEXT: Readonly<Record<InterruptibleAction, string>> = {
  grading: "The local service stopped while grading. This run may not have been saved; check the student's saved runs before grading again.",
  "save-run": "The local service stopped while saving this run. It may not have been saved; select Find saved records to check before saving again.",
  "save-criterion": "The local service stopped while saving these edits. They may not have been saved; check the student's saved records before saving again.",
  discussion: "The local service stopped while drafting the reply. Nothing was saved, so select Analyze again once the service is running.",
  "grading-policy": "The local service stopped while saving the grading policy. It may not have been saved; reload the page and check it before saving again.",
  directions: "The local service stopped while saving the directions. They may not have been saved; reload the page and check them before saving again.",
  announcement: "The local service stopped while drafting the announcement. Nothing was saved, so select Generate announcement again once the service is running.",
  "announcement-profile": "The local service stopped while saving your reference material. It may not have been saved; reload the page and check it before saving again.",
  "intro-video-upload": "The local service stopped while transcribing the video. Nothing was saved, so select Transcribe uploaded video again once the service is running.",
  "intro-video-capture": "The local service stopped while transcribing the video. The SpeedGrader capture was lost with it, so capture the video again in SpeedGrader."
};

/** The lost-work message for an action, or null when the error was not a service outage. */
export function interruptedText(action: InterruptibleAction, error: unknown): string | null {
  return error instanceof ServiceUnavailableError ? INTERRUPTED_TEXT[action] : null;
}

export interface InterruptedWork {
  note: (key: string, action: InterruptibleAction, error: unknown) => void;
  clear: (key: string) => void;
  /** Removes every message whose key starts with prefix, for example all "save-criterion-" notes. */
  clearPrefix: (prefix: string) => void;
  textFor: (key: string) => string | null;
}

/** Lost-work messages keyed by control. note, clear and clearPrefix keep their identity across renders. */
export function useInterruptedWork(): InterruptedWork {
  const [texts, setTexts] = useState<Readonly<Record<string, string>>>({});
  const note = useCallback((key: string, action: InterruptibleAction, error: unknown): void => {
    const text = interruptedText(action, error);
    if (text === null) return;
    setTexts((current) => ({ ...current, [key]: text }));
  }, []);
  const clear = useCallback((key: string): void => {
    setTexts((current) => (key in current
      ? Object.fromEntries(Object.entries(current).filter(([name]) => name !== key))
      : current));
  }, []);
  const clearPrefix = useCallback((prefix: string): void => {
    setTexts((current) => (Object.keys(current).some((name) => name.startsWith(prefix))
      ? Object.fromEntries(Object.entries(current).filter(([name]) => !name.startsWith(prefix)))
      : current));
  }, []);
  const textFor = useCallback((key: string): string | null => texts[key] ?? null, [texts]);
  return { note, clear, clearPrefix, textFor };
}
