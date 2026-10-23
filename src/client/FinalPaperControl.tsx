import type { ChangeEvent, JSX } from 'react';
import { FINAL_PAPER_STUDENT_MESSAGE } from '../shared/grading-limits';

interface FinalPaperControlProps {
  checked: boolean;
  studentSelected: boolean;
  onChange: (checked: boolean) => void;
}

/** Final paper checkbox. Its message sits beside it so the reason Generate is disabled is visible. */
export function FinalPaperControl({ checked, studentSelected, onChange }: FinalPaperControlProps): JSX.Element {
  return (
    <div className="final-paper-control">
      <label className="switch-row">
        <input id="final-paper" type="checkbox" checked={checked}
          onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.checked)} />
        <span>Final paper</span>
      </label>
      <small>Check this for a final submission. Earlier saved feedback for this student is reviewed and the comments say whether it was taken on board.</small>
      {checked && !studentSelected && <small className="field-error" role="alert">{FINAL_PAPER_STUDENT_MESSAGE}</small>}
    </div>
  );
}
