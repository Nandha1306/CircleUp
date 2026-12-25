ALTER TABLE expenses
  ADD COLUMN updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN deleted_at timestamptz(3),
  ADD COLUMN deleted_by uuid;

UPDATE expenses SET updated_at = created_at;

CREATE TABLE expense_mutation_receipts (
  group_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  action text NOT NULL CHECK (action IN ('edit', 'delete')),
  expense_id uuid NOT NULL REFERENCES expenses(id),
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (group_id, actor_id, idempotency_key)
);
