ALTER TABLE reports DROP CONSTRAINT reports_target_type_check;
ALTER TABLE reports ADD CONSTRAINT reports_target_type_check
  CHECK (target_type IN ('group','user','photo','call','message'));

-- Access receipts contain neither message text nor the reporter's identity.
CREATE TABLE message_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  message_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('message.previewed','message.removal_requested')),
  reason text CHECK (char_length(reason) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action='message.removal_requested') = (reason IS NOT NULL))
);
CREATE INDEX message_actions_page ON message_actions(created_at DESC,id DESC);

CREATE OR REPLACE VIEW admin_audit AS
  SELECT id,actor_id,'report.' || decision AS action,report_id::text AS resource_id,created_at,reason
  FROM report_decisions
  UNION ALL
  SELECT id,actor_id,action,resource_id,created_at,NULL FROM catalog_changes
  UNION ALL
  SELECT id,actor_id,action,photo_id::text,created_at,reason FROM photo_actions
  UNION ALL
  SELECT id,actor_id,action,message_id::text,created_at,reason FROM message_actions;
