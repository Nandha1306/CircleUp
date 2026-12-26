-- Earlier local announcements named the group as subject. Keep a durable
-- record for operator review instead of guessing who should be excluded.
CREATE TABLE announcement_sender_quarantine (
  envelope_id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  event_id uuid NOT NULL,
  occurrence_id uuid NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, event_id, occurrence_id)
);
