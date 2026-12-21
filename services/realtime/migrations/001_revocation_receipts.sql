CREATE SCHEMA IF NOT EXISTS realtime;
CREATE TABLE realtime.processed_events (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(consumer_name,event_id)
);
CREATE TABLE realtime.revoked_sessions (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  revoked_at timestamptz NOT NULL,
  source_event_id uuid NOT NULL
);
CREATE TABLE realtime.delivery_failures (
  consumer_name text NOT NULL,
  entry_id text NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0),
  last_error text NOT NULL CHECK(last_error='PROCESSING_FAILED'),
  PRIMARY KEY(consumer_name,entry_id)
);
