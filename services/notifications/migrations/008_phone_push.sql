-- Existing inbox history must not trigger a new phone notification.
ALTER TABLE notifications ADD COLUMN phone_push_due boolean NOT NULL DEFAULT false;
ALTER TABLE notifications ALTER COLUMN phone_push_due SET DEFAULT true;
CREATE INDEX notifications_phone_push_due ON notifications(created_at) WHERE phone_push_due;

-- A device token belongs to one account. Registration by another account must
-- first remove the old registration through its authenticated sign-out flow.
CREATE UNIQUE INDEX notification_phone_token_unique
  ON notification_devices(platform,token) WHERE platform IN ('android','ios');
