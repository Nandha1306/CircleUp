BEGIN;
-- A teen who accepted an invitation and is waiting for a parent; not a membership yet.
CREATE TABLE group_join_approvals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 group_id uuid NOT NULL REFERENCES groups(id),
 user_id uuid NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','declined','expired')),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
 decided_by uuid,
 decided_at timestamptz,
 CHECK((status IN ('approved','declined'))=(decided_by IS NOT NULL))
);
CREATE UNIQUE INDEX group_join_approvals_open ON group_join_approvals(group_id,user_id) WHERE status='pending';
CREATE INDEX group_join_approvals_user ON group_join_approvals(user_id,created_at);
COMMIT;
