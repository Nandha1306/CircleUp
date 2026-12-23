CREATE TABLE identity.policies (
  id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  scope_type text NOT NULL CHECK (scope_type IN ('global','region','organization')),
  scope_id text NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  age_min integer NOT NULL CHECK (age_min > 0),
  age_max integer NOT NULL CHECK (age_max >= age_min),
  PRIMARY KEY (scope_type, scope_id)
);
INSERT INTO identity.policies(scope_type,scope_id,version,age_min,age_max)
  SELECT 'global','',version,age_min,age_max FROM identity.registration_policy;
CREATE TABLE identity.policy_history (
  id uuid PRIMARY KEY,
  scope_type text NOT NULL,
  scope_id text NOT NULL,
  version integer NOT NULL,
  actor_id uuid NOT NULL,
  request_id text NOT NULL,
  reason text NOT NULL,
  before_values jsonb NOT NULL,
  after_values jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope_type, scope_id, version)
);
CREATE TABLE identity.policy_receipts (
  actor_id uuid NOT NULL,
  key text NOT NULL,
  request_hash text NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (actor_id, key)
);
INSERT INTO identity.policy_history(id,scope_type,scope_id,version,actor_id,request_id,reason,before_values,after_values)
SELECT gen_random_uuid(),'global','',version,'00000000-0000-0000-0000-000000000000',
  'migration','Migrated registration policy',
  jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||version,
    'values',jsonb_build_object('registrationAgeMin',age_min,'registrationAgeMax',age_max)),
  jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||version,
    'values',jsonb_build_object('registrationAgeMin',age_min,'registrationAgeMax',age_max))
FROM identity.policies WHERE scope_type='global';
CREATE TABLE identity.policy_outbox (
  id uuid PRIMARY KEY,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
