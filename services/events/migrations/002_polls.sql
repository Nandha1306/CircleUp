CREATE TABLE group_polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  creator_id uuid NOT NULL,
  question text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 200),
  closes_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX group_polls_page ON group_polls(group_id, created_at, id);

CREATE TABLE group_poll_options (
  poll_id uuid NOT NULL REFERENCES group_polls(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 9),
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120),
  PRIMARY KEY (poll_id, id),
  UNIQUE (poll_id, position)
);

CREATE TABLE group_poll_votes (
  poll_id uuid NOT NULL,
  user_id uuid NOT NULL,
  option_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (poll_id, user_id),
  FOREIGN KEY (poll_id, option_id) REFERENCES group_poll_options(poll_id, id)
);

CREATE TABLE group_poll_receipts (
  user_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (user_id, idempotency_key)
);

CREATE TABLE event_event_outbox (
  id uuid PRIMARY KEY,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0
);
CREATE INDEX event_event_outbox_due ON event_event_outbox(next_attempt_at, created_at, id)
  WHERE published_at IS NULL;
