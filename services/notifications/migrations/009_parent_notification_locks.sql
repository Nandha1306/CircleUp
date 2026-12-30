BEGIN;

-- Keep one dated lock per guardian so one parent cannot remove another parent's choice.
CREATE TABLE notification_parent_locks (
  child_id UUID NOT NULL,
  guardian_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (child_id, guardian_id)
);

CREATE INDEX notification_parent_locks_guardian
  ON notification_parent_locks (guardian_id, child_id);

COMMIT;
