-- Durable logical-call and device receipts are independent of inbox/email work.
CREATE TABLE call_push_events (
  call_id uuid PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  group_id uuid NOT NULL,
  caller_id uuid,
  callee_id uuid,
  expires_at timestamptz NOT NULL,
  ended boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE call_push_deliveries (
  call_id uuid NOT NULL REFERENCES call_push_events(call_id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES notification_devices(device_id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sending','sent','skipped')),
  PRIMARY KEY(call_id,device_id)
);
CREATE INDEX call_push_pending ON call_push_deliveries(call_id) WHERE state='pending';
