-- Identity owns these records. This migration is run inside the migration runner's transaction.
CREATE SCHEMA IF NOT EXISTS identity;

CREATE TABLE identity.registration_policy (
  scope text PRIMARY KEY CHECK (scope = 'global'),
  version integer NOT NULL CHECK (version > 0),
  age_min integer NOT NULL CHECK (age_min > 0),
  age_max integer NOT NULL CHECK (age_max >= age_min),
  time_zone text NOT NULL CHECK (time_zone = 'UTC'),
  development_default boolean NOT NULL DEFAULT true
);
-- Explicit development seed from OpenAPI examples; not approved production enrollment policy.
INSERT INTO identity.registration_policy VALUES ('global', 1, 18, 90, 'UTC', true);

CREATE TABLE identity.accounts (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  email_verified_at timestamptz NOT NULL,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 80),
  date_of_birth date NOT NULL,
  region text NOT NULL CHECK (region ~ '^[A-Z]{2}$'),
  consent_version text NOT NULL CHECK (char_length(consent_version) BETWEEN 1 AND 40),
  registration_policy_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE identity.email_challenges (
  email text PRIMARY KEY,
  id uuid NOT NULL,
  digest bytea NOT NULL CHECK (octet_length(digest) = 32),
  expires_at timestamptz NOT NULL,
  resend_at timestamptz NOT NULL,
  failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  consumed boolean NOT NULL DEFAULT false
);
CREATE INDEX email_challenges_expiry ON identity.email_challenges(expires_at);
