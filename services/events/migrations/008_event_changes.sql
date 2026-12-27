-- version lets the server refuse an edit that was made from an old copy of the event.
-- A cancelled event keeps its row, so members can still see that it was called off.
ALTER TABLE events
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by uuid,
  -- cancelled_by may be empty on a cancelled event: account deletion clears it.
  ADD CONSTRAINT events_cancelled_by_needs_time
    CHECK (cancelled_by IS NULL OR cancelled_at IS NOT NULL);

-- Receipts for edits and cancellations. event_idempotency covers creation only.
CREATE TABLE event_change_idempotency (
  caller_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (caller_id, idempotency_key)
);
