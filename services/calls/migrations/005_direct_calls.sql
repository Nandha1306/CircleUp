-- Null means a group call; a user id marks a one-to-one call to that member.
ALTER TABLE calls ADD COLUMN callee_id uuid CHECK (callee_id IS NULL OR callee_id <> started_by);
