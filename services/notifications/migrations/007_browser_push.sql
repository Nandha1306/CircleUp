-- Existing notifications stay quiet; only rows written from now on ask for a browser notice.
ALTER TABLE notifications ADD COLUMN push_due boolean NOT NULL DEFAULT false;
ALTER TABLE notifications ALTER COLUMN push_due SET DEFAULT true;
CREATE INDEX notifications_push_due ON notifications(created_at) WHERE push_due;
