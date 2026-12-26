CREATE TABLE poll_closure_receipts (
  envelope_id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  poll_id uuid NOT NULL,
  closed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, poll_id, closed_at)
);

ALTER TABLE notifications ADD COLUMN poll_id uuid CHECK (poll_id IS NULL OR group_id IS NOT NULL);
CREATE INDEX notifications_poll_target ON notifications(group_id, poll_id) WHERE poll_id IS NOT NULL;
