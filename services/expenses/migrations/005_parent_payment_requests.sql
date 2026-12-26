CREATE TABLE expense_parent_payment_requests (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  currency text NOT NULL,
  child_id uuid NOT NULL,
  parent_id uuid NOT NULL,
  to_user_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 999999999999999999),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
  settlement_id uuid,
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  decided_at timestamptz(3),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  fingerprint text NOT NULL,
  CHECK (child_id <> to_user_id),
  FOREIGN KEY (group_id,currency) REFERENCES expense_ledgers(group_id,currency),
  UNIQUE (group_id,child_id,idempotency_key)
);
CREATE INDEX expense_parent_requests_parent ON expense_parent_payment_requests(parent_id,created_at DESC,id DESC);
CREATE INDEX expense_parent_requests_group_child ON expense_parent_payment_requests(group_id,child_id,created_at DESC,id DESC);

CREATE TABLE expense_parent_decision_receipts (
  request_id uuid NOT NULL REFERENCES expense_parent_payment_requests(id),
  parent_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  decision text NOT NULL CHECK (decision IN ('approve','decline')),
  PRIMARY KEY (request_id,parent_id,idempotency_key)
);
