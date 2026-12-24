ALTER TABLE media.photo_reservations
  DROP CONSTRAINT photo_reservations_status_check,
  ADD CONSTRAINT photo_reservations_status_check
    CHECK (status IN ('reserved','expired','submitted','ready','rejected','deleted')),
  ADD COLUMN deleted_at timestamptz;

CREATE TABLE media.deletion_receipts (
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 512),
  group_id uuid NOT NULL,
  photo_id uuid NOT NULL REFERENCES media.photo_reservations(id),
  PRIMARY KEY (actor_id, idempotency_key)
);
CREATE UNIQUE INDEX photo_deleted_once ON media.outbox ((event->'data'->>'photoId'))
  WHERE event->>'type' = 'photo.deleted';
