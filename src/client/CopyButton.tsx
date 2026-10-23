import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';

type CopyState = 'idle' | 'copied' | 'failed';

const COPY_LABEL_RESET_MS: number = 1500;
const TRANSIENT_LABELS: Record<Exclude<CopyState, 'idle'>, string> = { copied: 'Copied', failed: 'Copy failed' };

interface CopyButtonProps {
  label: string;
  /** Resolves true when the text reached the clipboard. */
  onCopy: () => Promise<boolean>;
  disabled?: boolean;
  className?: string;
}

interface CopyStateControls {
  state: CopyState;
  report: (copied: boolean) => void;
}

function useCopyState(): CopyStateControls {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const report = useCallback((copied: boolean): void => {
    window.clearTimeout(timer.current);
    setState(copied ? 'copied' : 'failed');
    timer.current = window.setTimeout(() => setState('idle'), COPY_LABEL_RESET_MS);
  }, []);
  return { state, report };
}

/**
 * Copy button whose own label reads "Copied" (or "Copy failed") for 1.5 s after a click.
 * The original label stays in the layout, hidden, so the button keeps its resting width.
 */
export function CopyButton({ label, onCopy, disabled = false, className }: CopyButtonProps): JSX.Element {
  const { state, report } = useCopyState();
  async function handleClick(): Promise<void> {
    try {
      report(await onCopy());
    } catch {
      report(false);
    }
  }
  return (
    <button type="button" className={className} disabled={disabled} onClick={() => void handleClick()}>
      <span className="copy-button-label">
        <span className={state === 'idle' ? undefined : 'copy-button-hidden'}>{label}</span>
        {state !== 'idle' && <span>{TRANSIENT_LABELS[state]}</span>}
      </span>
    </button>
  );
}
