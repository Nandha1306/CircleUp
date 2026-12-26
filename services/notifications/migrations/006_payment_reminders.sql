CREATE TABLE payment_reminder_receipts (
  envelope_id uuid PRIMARY KEY,
  reminder_id uuid NOT NULL UNIQUE,
  group_id uuid NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
