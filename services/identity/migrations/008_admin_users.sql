ALTER TABLE identity.accounts
  ADD COLUMN suspended boolean NOT NULL DEFAULT false;

CREATE TABLE identity.user_moderation_audit (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES identity.accounts(id),
  target_id uuid NOT NULL REFERENCES identity.accounts(id),
  action text NOT NULL CHECK (action IN ('suspend','reinstate')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 1000),
  request_id text NOT NULL CHECK (char_length(request_id) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_moderation_audit_target ON identity.user_moderation_audit(target_id,created_at,id);

CREATE TABLE identity.user_moderation_idempotency (
  actor_id uuid NOT NULL REFERENCES identity.accounts(id),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  target_id uuid NOT NULL REFERENCES identity.accounts(id),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,idempotency_key)
);
