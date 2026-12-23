CREATE TABLE expense_settlements (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL,
  currency text NOT NULL,
  from_user_id uuid NOT NULL,
  to_user_id uuid NOT NULL,
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 999999999999999999),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed')),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  confirmed_at timestamptz(3),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  fingerprint text NOT NULL,
  CHECK (from_user_id <> to_user_id),
  CHECK ((status = 'pending' AND confirmed_at IS NULL) OR
         (status = 'confirmed' AND confirmed_at IS NOT NULL)),
  FOREIGN KEY (group_id, currency) REFERENCES expense_ledgers(group_id, currency),
  UNIQUE (group_id, from_user_id, idempotency_key),
  UNIQUE (group_id, to_user_id, id)
);
CREATE INDEX expense_settlements_group ON expense_settlements(group_id, status);

CREATE TABLE expense_confirmation_receipts (
  group_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  settlement_id uuid NOT NULL,
  PRIMARY KEY (group_id, recipient_id, idempotency_key),
  FOREIGN KEY (group_id, recipient_id, settlement_id)
    REFERENCES expense_settlements(group_id, to_user_id, id)
);
