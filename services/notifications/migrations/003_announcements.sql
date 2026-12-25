-- One receipt covers the entire atomic fan-out, including muted recipients.
CREATE TABLE announcement_receipts (
  envelope_id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  event_id uuid NOT NULL,
  occurrence_id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, event_id, occurrence_id)
);
