import type { JSX } from 'react';
import type {
  CatalogMatch, CitationTopicFit, InTextCitationCheck, QuotationCheck, ReferenceCheck, ReferenceEntryCheck
} from '../shared/types';

interface Badge {
  label: string;
  badgeClass: string;
}

const TOPIC_FIT_BADGES: Record<CitationTopicFit, Badge> = {
  fits: { label: 'Fits the source', badgeClass: 'ready' },
  unclear: { label: 'Unclear', badgeClass: 'review' },
  does_not_fit: { label: 'Does not fit the source', badgeClass: 'ai-high' },
  no_matching_reference: { label: 'No matching reference', badgeClass: 'ai-high' }
};

function catalogBadge(catalog: CatalogMatch): Badge {
  if (catalog.status === 'found') {
    if (catalog.viaReview) return { label: 'Found through a review in Crossref', badgeClass: 'ready' };
    return { label: catalog.source === 'crossref' ? 'Found in Crossref' : 'Found in Open Library', badgeClass: 'ready' };
  }
  if (catalog.status === 'not_found') return { label: 'Not located, check manually', badgeClass: 'review' };
  return { label: 'Lookup failed, check manually', badgeClass: 'review' };
}

function catalogDetails(catalog: CatalogMatch): string {
  const parts: string[] = [catalog.title ?? '', catalog.authors.join(', '), catalog.year ? String(catalog.year) : '']
    .filter((part: string): boolean => part.length > 0);
  return parts.join(' · ');
}

function ReferenceItem({ item }: { item: ReferenceEntryCheck }): JSX.Element {
  const badge: Badge = catalogBadge(item.catalog);
  return (
    <>
      <span className={`badge ${badge.badgeClass}`}>{badge.label}</span>{' '}
      <span className={`badge ${item.citedInText ? 'ready' : 'review'}`}>{item.citedInText ? 'Cited in text' : 'Not cited in text'}</span>
      <p>{item.entry}</p>
      {item.catalog.status === 'found' && <small>
        Catalog record: {catalogDetails(item.catalog)}
        {item.catalog.url && <> · <a href={item.catalog.url} target="_blank" rel="noreferrer noopener">open record</a></>}
      </small>}
      {item.detailIssues && <p className="warning-text">{item.detailIssues}</p>}
    </>
  );
}

function CitationItem({ item }: { item: InTextCitationCheck }): JSX.Element {
  const badge: Badge = TOPIC_FIT_BADGES[item.topicFit];
  return (
    <>
      <span className={`badge ${badge.badgeClass}`}>{badge.label}</span> <strong>{item.citation}</strong>
      <p><q>{item.claim}</q></p>
      {item.note && <small>{item.note}</small>}
    </>
  );
}

function QuotationItem({ item }: { item: QuotationCheck }): JSX.Element {
  const mismatch: boolean = item.status === 'likely_mismatch';
  return (
    <>
      <span className={`badge ${mismatch ? 'ai-high' : 'review'}`}>{mismatch ? 'Likely mismatch' : 'Not verifiable, check by hand'}</span>
      {item.citation && <> <strong>{item.citation}</strong></>}
      <p><q>{item.quote}</q></p>
      {item.note && <small>{item.note}</small>}
    </>
  );
}

function ItemList<T>({ title, items, empty, render }: {
  title: string; items: T[]; empty: string; render: (item: T) => JSX.Element;
}): JSX.Element {
  return (
    <div>
      <h4>{title}</h4>
      {items.length ? <ul className="reference-check-list">{items.map((item: T, index: number) => <li key={index}>{render(item)}</li>)}</ul> : <p>{empty}</p>}
    </div>
  );
}

interface ReferenceCheckPanelProps {
  check: ReferenceCheck;
}

/** Advisory reference and citation check (Claude backend). Shown for this session only and never saved. */
export function ReferenceCheckPanel({ check }: ReferenceCheckPanelProps): JSX.Element {
  const located: number = check.references.filter((item: ReferenceEntryCheck): boolean => item.catalog.status === 'found').length;
  const uncited: number = check.references.filter((item: ReferenceEntryCheck): boolean => !item.citedInText).length;
  return (
    <section className="panel" aria-labelledby="reference-check-heading">
      <div className="section-heading">
        <div><span className="step">Ref</span><h2 id="reference-check-heading">Reference and citation check</h2></div>
        <p>Shown for this grading session only. It is not saved with the run.</p>
      </div>
      <div className="ai-use-score">
        {check.referenceListFound
          ? <strong>{located} of {check.references.length} references located · {uncited} not cited in text</strong>
          : <strong>No reference list was found</strong>}
      </div>
      {check.summary && <p className="ai-use-summary">{check.summary}</p>}
      {check.unverifiedCount > 0 && <p className="warning-text">{check.unverifiedCount} citation(s) or quotation(s) were discarded because their text was not found in the submission.</p>}
      <div className="analysis-copy">
        <ItemList title="Reference list" items={check.references} empty="No reference entries to check." render={(item: ReferenceEntryCheck): JSX.Element => <ReferenceItem item={item} />} />
        <ItemList title="In-text citations" items={check.citations} empty="No in-text citations or footnotes pointing to a source were found." render={(item: InTextCitationCheck): JSX.Element => <CitationItem item={item} />} />
        <ItemList title="Direct quotations" items={check.quotations} empty="No direct quotations were found." render={(item: QuotationCheck): JSX.Element => <QuotationItem item={item} />} />
      </div>
      <div className="privacy-warning">
        <p><strong>Advisory only. It does not change any rubric points.</strong> "Located" means a matching title was found in Crossref or Open Library. "Not located" is not proof that a source is fake: study Bibles, websites, and older or specialist books are often missing from these catalogs. Topic fit is judged from each source's title and catalog subjects, not its full text, so quotations and page numbers cannot be verified here.</p>
      </div>
    </section>
  );
}
