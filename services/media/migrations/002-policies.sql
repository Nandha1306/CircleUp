-- Scoped rows may omit individual keys and inherit organization > region > global.
CREATE TABLE media.policies (
  id uuid NOT NULL UNIQUE,
  scope_type text NOT NULL CHECK (scope_type IN ('global','region','organization')),
  scope_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  enabled boolean,
  image_max_bytes bigint CHECK (image_max_bytes > 0 AND image_max_bytes <= 9007199254740991),
  group_storage_max_bytes bigint CHECK (group_storage_max_bytes > 0 AND group_storage_max_bytes <= 9007199254740991),
  PRIMARY KEY (scope_type, scope_id),
  CHECK ((scope_type = 'global' AND scope_id = '') OR
         (scope_type = 'region' AND scope_id ~ '^[A-Z]{2}$') OR
         (scope_type = 'organization' AND scope_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')),
  CHECK (scope_type <> 'global' OR
         (enabled IS NOT NULL AND image_max_bytes IS NOT NULL AND group_storage_max_bytes IS NOT NULL))
);

-- Start disabled until an authorized edit confirms deployment limits. These
-- byte limits are baseline examples, not a claim of sponsor-approved defaults.
INSERT INTO media.policies VALUES
  ('00000000-0000-4000-8000-000000000903','global','',1,false,10000000,100000000);

CREATE TABLE media.policy_audit (
  id uuid PRIMARY KEY,
  policy_id uuid NOT NULL REFERENCES media.policies(id),
  actor_id uuid NOT NULL,
  request_id text NOT NULL,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 400),
  before_values jsonb,
  after_values jsonb NOT NULL,
  revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (policy_id, revision)
);

-- Durable delivery is implemented separately; pending rows are never discarded.
CREATE TABLE media.outbox (
  id uuid PRIMARY KEY,
  event jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);

CREATE TABLE media.policy_receipts (
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (actor_id, idempotency_key)
);
