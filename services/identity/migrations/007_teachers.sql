-- One row marks an adult CircleUp account as a teacher.
CREATE TABLE identity.teachers (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE,
  granted_by uuid NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now()
);

-- Audit history of teacher grants and removals; only written when state changes.
CREATE TABLE identity.teacher_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  admin_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('GRANTED', 'REMOVED')),
  request_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX teacher_changes_account ON identity.teacher_changes(account_id, created_at);
