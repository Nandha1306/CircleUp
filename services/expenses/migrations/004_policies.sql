ALTER TABLE expense_policy ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE expense_policy ADD CONSTRAINT expense_policy_id_unique UNIQUE (id);
ALTER TABLE expense_policy ADD CONSTRAINT expense_policy_revision_positive CHECK (revision > 0);

CREATE SEQUENCE expense_policy_revision_seq AS integer MINVALUE 1 MAXVALUE 2147483647;
SELECT setval('expense_policy_revision_seq', revision, true) FROM expense_policy WHERE singleton;

CREATE TABLE expense_policy_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type text NOT NULL CHECK (scope_type IN ('region','organization')),
  scope_id text NOT NULL,
  enabled boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  UNIQUE (scope_type, scope_id),
  CHECK (
    (scope_type = 'region' AND scope_id ~ '^[A-Z]{2}$') OR
    (scope_type = 'organization' AND scope_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  )
);

CREATE TABLE expense_policy_audit (
  id uuid PRIMARY KEY,
  policy_id uuid NOT NULL,
  revision integer NOT NULL UNIQUE CHECK (revision > 0),
  actor_id uuid NOT NULL,
  request_id text NOT NULL,
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 400),
  before_values jsonb NOT NULL,
  after_values jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE expense_policy_receipts (
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (actor_id, idempotency_key)
);
