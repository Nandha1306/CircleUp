-- Who changed the events switch, when and why. Rows are only ever added.
CREATE TABLE events_policy_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope text NOT NULL,
  revision integer NOT NULL UNIQUE CHECK (revision > 0),
  actor_id uuid NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 400),
  before_enabled boolean NOT NULL,
  after_enabled boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE events_policy_receipts (
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (actor_id, idempotency_key)
);
