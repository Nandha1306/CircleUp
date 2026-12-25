ALTER TABLE group_polls
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN final_result text CHECK (final_result IN ('winner','tie','no_votes')),
  ADD COLUMN winner_option_id uuid,
  ADD COLUMN tied_option_ids jsonb,
  ADD COLUMN final_options jsonb,
  ADD CONSTRAINT poll_closure_complete CHECK (
    (closed_at IS NULL AND final_result IS NULL AND winner_option_id IS NULL
      AND tied_option_ids IS NULL AND final_options IS NULL)
    OR
    (closed_at IS NOT NULL AND final_result IS NOT NULL AND tied_option_ids IS NOT NULL
      AND final_options IS NOT NULL AND
      ((final_result='winner' AND winner_option_id IS NOT NULL)
        OR (final_result IN ('tie','no_votes') AND winner_option_id IS NULL)))
  );

CREATE INDEX group_polls_due ON group_polls(closes_at,id) WHERE closed_at IS NULL;

-- This timestamp is established once by the migration and survives worker restarts.
CREATE TABLE poll_closure_deployment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  cutoff timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO poll_closure_deployment(singleton) VALUES(true);
