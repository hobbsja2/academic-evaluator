import type { JSX } from 'react';
import type {
  FeedbackIncorporationItem, IncorporationStatus, PriorFeedbackRunLabel, PriorFeedbackSummary
} from '../shared/types';

/** What a Final paper run returned about earlier feedback. Professor-only. */
export interface FinalReview {
  priorFeedback: PriorFeedbackSummary;
  items: FeedbackIncorporationItem[];
}

interface StatusBadge {
  label: string;
  badgeClass: string;
}

// Text and colour both differ, so the status reads without relying on colour.
const STATUS_BADGES: Record<IncorporationStatus, StatusBadge> = {
  addressed: { label: 'Addressed', badgeClass: 'ready' },
  partly_addressed: { label: 'Partly addressed', badgeClass: 'review' },
  not_addressed: { label: 'Not addressed', badgeClass: 'ai-high' }
};

interface IncorporationListProps {
  items: FeedbackIncorporationItem[];
}

/** One row per earlier feedback point: status badge, the point, and the note. */
export function IncorporationList({ items }: IncorporationListProps): JSX.Element {
  return (
    <div className="incorporation-list">
      {items.map((item: FeedbackIncorporationItem, index: number) => {
        const badge: StatusBadge = STATUS_BADGES[item.status];
        return (
          <div className="history-result incorporation-item" key={`${index}-${item.earlierPoint.slice(0, 24)}`}>
            <span className={`badge ${badge.badgeClass}`}>{badge.label}</span>
            <strong> {item.earlierPoint}</strong>
            <p>{item.note}</p>
          </div>
        );
      })}
    </div>
  );
}

const LOCAL_MODEL_CAVEAT = 'Local model: the comments below may not mention earlier feedback, so check them against this list.';

function runCountLabel(runCount: number): string {
  return `Earlier feedback used: ${runCount} saved run${runCount === 1 ? '' : 's'}`;
}

interface UsedRunListProps {
  runs: PriorFeedbackRunLabel[];
}

/** Which earlier runs the paper was compared with, so a run of the same paper is easy to spot. */
function UsedRunList({ runs }: UsedRunListProps): JSX.Element | null {
  if (!runs.length) return null;
  return (
    <ul className="incorporation-runs" aria-label="Earlier runs used">
      {runs.map((run: PriorFeedbackRunLabel, index: number) => (
        <li key={`${index}-${run.gradedOn}`}>{run.assignmentTitle}, graded {run.gradedOn}</li>
      ))}
    </ul>
  );
}

interface FeedbackIncorporationPanelProps {
  review: FinalReview;
}

/** Final paper review shown above the criterion cards. Never part of a Canvas comment. */
export function FeedbackIncorporationPanel({ review }: FeedbackIncorporationPanelProps): JSX.Element {
  const { priorFeedback, items } = review;
  return (
    <section className="panel" aria-labelledby="incorporation-heading">
      <div className="section-heading">
        <div><span className="step">F</span><h2 id="incorporation-heading">Feedback incorporation</h2></div>
        <p>For you only. This review is never part of a Canvas comment.</p>
      </div>
      {priorFeedback.found ? <>
        <p className="ai-use-summary">{runCountLabel(priorFeedback.runCount)}</p>
        <UsedRunList runs={priorFeedback.runs} />
        {priorFeedback.backend === 'ollama' && <p className="warning-text">{LOCAL_MODEL_CAVEAT}</p>}
        {items.length
          ? <IncorporationList items={items} />
          : <p>The grader listed no distinct points from the earlier feedback. Check the comments below.</p>}
      </> : <p className="warning-text">No earlier saved feedback was found for this student in this course. Save draft runs (and use Save approved edits for any changes) so they can be used.</p>}
    </section>
  );
}
