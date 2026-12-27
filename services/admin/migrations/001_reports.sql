-- What members reported. Ids are opaque: Identity, Groups, Media and Calls own the targets.
CREATE TABLE reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL,
  target_type text NOT NULL CHECK (target_type IN ('group', 'user', 'photo', 'call')),
  target_id uuid NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  UNIQUE (reporter_id, idempotency_key)
);
CREATE INDEX reports_page ON reports(created_at DESC, id DESC);
CREATE INDEX reports_by_reporter ON reports(reporter_id, created_at);
-- The same person cannot fill the queue with one target.
CREATE UNIQUE INDEX reports_one_open ON reports(reporter_id, target_type, target_id)
  WHERE status = 'open';

-- One final decision for each report. This is also the audit log, so rows never change.
CREATE TABLE report_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL UNIQUE REFERENCES reports(id),
  actor_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('resolved', 'dismissed')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX report_decisions_page ON report_decisions(created_at DESC, id DESC);
