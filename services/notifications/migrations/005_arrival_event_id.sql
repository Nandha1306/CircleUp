ALTER TABLE notifications
  ADD COLUMN event_id uuid;

CREATE UNIQUE INDEX notifications_event_recipient
  ON notifications(event_id, user_id)
  WHERE event_id IS NOT NULL;
