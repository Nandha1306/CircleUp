CREATE TABLE identity.admin_mfa_state (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id),
  window_started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0,
  last_counter bigint NOT NULL DEFAULT -1
);
