CREATE TABLE events_policy (
  scope text PRIMARY KEY CHECK (scope = 'global' OR scope LIKE 'region:%' OR scope LIKE 'organization:%'),
  revision integer NOT NULL CHECK (revision > 0),
  settings jsonb NOT NULL CHECK (settings ? 'enabled' AND jsonb_typeof(settings->'enabled') = 'boolean')
);
INSERT INTO events_policy(scope, revision, settings)
VALUES ('global', 1, '{"enabled":true}');

CREATE TABLE event_announce_idempotency (
  caller_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (caller_id, idempotency_key)
);

CREATE INDEX event_announce_rate ON event_announce_idempotency(caller_id, created_at);

CREATE TABLE event_announce_outbox (
  id uuid PRIMARY KEY,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_token uuid,
  lease_until timestamptz
);
CREATE INDEX event_announce_outbox_due ON event_announce_outbox(next_attempt_at, created_at, id)
  WHERE published_at IS NULL;
