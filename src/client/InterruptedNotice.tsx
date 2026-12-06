import type { JSX } from "react";

interface InterruptedNoticeProps {
  text: string | null;
}

/** Inline lost-work message shown right after the control whose request was cut off. */
export function InterruptedNotice({ text }: InterruptedNoticeProps): JSX.Element | null {
  return text === null ? null : <small className="field-error" role="alert">{text}</small>;
}
