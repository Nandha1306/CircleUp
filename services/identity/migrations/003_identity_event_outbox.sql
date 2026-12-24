CREATE TABLE identity.event_outbox (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  last_error text CHECK (last_error IS NULL OR last_error = 'PUBLISH_UNAVAILABLE'),
  UNIQUE(session_id)
);
-- Events survive account deletion; only the producer's one-time session transition is unique.
CREATE INDEX identity_outbox_due ON identity.event_outbox(next_attempt_at)
  WHERE published_at IS NULL;
