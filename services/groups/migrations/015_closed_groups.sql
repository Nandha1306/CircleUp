-- A circle its owner deleted. The rows stay, so an administrator can restore it.
ALTER TABLE groups ADD COLUMN closed_at timestamptz;
ALTER TABLE groups ADD COLUMN closed_by uuid;
