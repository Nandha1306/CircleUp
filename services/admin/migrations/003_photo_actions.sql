-- What admins did with reported photos: every look and every removal. Rows are only ever added.
CREATE TABLE photo_actions (
  -- A removal keeps the id of its Media event, so the same event cannot be saved twice.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('photo.previewed', 'photo.removed')),
  photo_id uuid NOT NULL,
  reason text CHECK (char_length(reason) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Only a removal has a reason, and it always has one.
  CHECK ((action = 'photo.removed') = (reason IS NOT NULL))
);
CREATE INDEX photo_actions_page ON photo_actions(created_at DESC, id DESC);

-- Finds the open reports about one photo.
CREATE INDEX reports_open_target ON reports(target_type, target_id) WHERE status = 'open';

-- The Audit page reads this view, so the new rows appear there too.
CREATE OR REPLACE VIEW admin_audit AS
  SELECT id, actor_id, 'report.' || decision AS action, report_id::text AS resource_id, created_at, reason
  FROM report_decisions
  UNION ALL
  SELECT id, actor_id, action, resource_id, created_at, NULL FROM catalog_changes
  UNION ALL
  SELECT id, actor_id, action, photo_id::text, created_at, reason FROM photo_actions;
