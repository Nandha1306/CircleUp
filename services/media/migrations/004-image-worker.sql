-- Durable outcomes and deduplication are committed before queue acknowledgement.
ALTER TABLE media.photo_reservations
  ADD COLUMN approved_key text,
  ADD COLUMN thumbnail_key text,
  ADD COLUMN width integer,
  ADD COLUMN height integer,
  ADD COLUMN rejection_code text,
  ADD COLUMN processed_at timestamptz;
CREATE TABLE media.worker_receipts (
  event_id uuid PRIMARY KEY,
  photo_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE media.worker_failures (
  message_id text PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 0,
  dead_lettered boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
