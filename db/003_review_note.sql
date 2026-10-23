-- Professor-only note per criterion result (integrity, ambiguity, unmapped
-- directions, undetermined timeliness). Never copied into the approved Canvas
-- comment and never injected as prior feedback. Nullable, so rows saved
-- before this migration stay valid.
ALTER TABLE criterion_results ADD COLUMN IF NOT EXISTS review_note text;
