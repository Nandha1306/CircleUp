-- One row is one login/refresh family; account DOB remains in Identity's account table.
CREATE TABLE identity.sessions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);

CREATE INDEX identity_sessions_account ON identity.sessions(account_id);
CREATE INDEX identity_sessions_expiry ON identity.sessions(expires_at);

-- Keep used generations so replay can revoke the family after a process restart.
CREATE TABLE identity.refresh_credentials (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  session_id uuid NOT NULL REFERENCES identity.sessions(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE INDEX identity_refresh_session ON identity.refresh_credentials(session_id);
