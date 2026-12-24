-- Original bytes stay private until the worker approves a derived image.
ALTER TABLE media.photo_reservations
  ADD COLUMN uploaded_bytes bigint CHECK (uploaded_bytes > 0),
  ADD COLUMN content_hash text,
  ADD COLUMN uploaded_at timestamptz,
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN storage_cleanup_pending boolean NOT NULL DEFAULT false;

CREATE TABLE media.completion_receipts (
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 512),
  group_id uuid NOT NULL,
  photo_id uuid NOT NULL REFERENCES media.photo_reservations(id),
  response jsonb NOT NULL,
  PRIMARY KEY (actor_id, idempotency_key)
);

-- Different completion keys must still enqueue only one processing job.
CREATE UNIQUE INDEX photo_submitted_once ON media.outbox ((event->'data'->>'photoId'))
  WHERE event->>'type' = 'photo.submitted';
CREATE INDEX photo_storage_cleanup ON media.photo_reservations(id)
  WHERE storage_cleanup_pending;
