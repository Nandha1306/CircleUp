CREATE TABLE location_event_outbox (
 id uuid PRIMARY KEY, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 published_at timestamptz, attempts integer NOT NULL DEFAULT 0,
 next_attempt_at timestamptz NOT NULL DEFAULT now(), lease_token uuid, lease_until timestamptz
);
CREATE INDEX location_events_due ON location_event_outbox(next_attempt_at) WHERE published_at IS NULL;
