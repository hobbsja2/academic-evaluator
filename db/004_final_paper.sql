-- Final paper grading. is_final marks a run graded with the Final paper box
-- checked, so later final papers never treat it as earlier feedback.
-- feedback_incorporation holds the professor-only list of earlier feedback
-- points and whether the final paper addressed each one (NULL for non-final
-- runs). Never copied into the approved Canvas comment. Additive: rows saved
-- before this migration read as is_final = false and NULL.
ALTER TABLE grading_runs ADD COLUMN IF NOT EXISTS is_final boolean NOT NULL DEFAULT false;
ALTER TABLE grading_runs ADD COLUMN IF NOT EXISTS feedback_incorporation jsonb;
