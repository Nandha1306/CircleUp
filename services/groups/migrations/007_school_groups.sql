BEGIN;
-- Mark circles created by a teacher from an email roster as school classes.
ALTER TABLE groups ADD COLUMN is_school boolean NOT NULL DEFAULT false;
CREATE INDEX idx_group_invites_group_id ON group_invites(group_id);
COMMIT;
