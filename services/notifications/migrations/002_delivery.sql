-- Retain completed receipts so replay cannot enqueue another email.
CREATE TABLE IF NOT EXISTS notification_delivery (
  event_id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('otp.requested','invite.created')),
  reference_id uuid NOT NULL,
  -- Only Groups can establish member ownership. External invitations have no member.
  member_id uuid,
  group_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','failed','suppressed')),
  UNIQUE(kind, reference_id)
);
CREATE INDEX IF NOT EXISTS notification_delivery_due
  ON notification_delivery(available_at) WHERE state='pending';
