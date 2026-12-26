CREATE TABLE expense_payment_reminders (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES expense_ledgers(group_id),
  sender_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL,
  next_allowed_at timestamptz NOT NULL,
  UNIQUE(group_id,sender_id,idempotency_key),
  CHECK(sender_id <> recipient_id)
);
CREATE INDEX expense_payment_reminders_pair
  ON expense_payment_reminders(group_id,sender_id,recipient_id,created_at DESC);
