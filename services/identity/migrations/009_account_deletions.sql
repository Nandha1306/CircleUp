-- Tracks the 7-day account deletion wait and per-service erasure receipts.
-- account_id has no foreign key so the record outlives the deleted account as an opaque id.
CREATE TABLE identity.account_deletions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('SCHEDULED', 'ERASING', 'CANCELLED', 'DONE')),
  requested_at timestamptz NOT NULL,
  erase_at timestamptz NOT NULL,
  finished_at timestamptz
);

CREATE UNIQUE INDEX account_deletions_open
  ON identity.account_deletions(account_id)
  WHERE status IN ('SCHEDULED', 'ERASING');

CREATE TABLE identity.account_erasure_receipts (
  deletion_id uuid NOT NULL REFERENCES identity.account_deletions(id),
  service text NOT NULL CHECK (service IN (
    'groups',
    'location',
    'media',
    'notifications',
    'expenses',
    'calls',
    'events'
  )),
  erased_at timestamptz NOT NULL,
  PRIMARY KEY (deletion_id, service)
);

-- Moderation history keeps only opaque ids, so it must not stop an account from being erased.
ALTER TABLE identity.user_moderation_audit
  DROP CONSTRAINT user_moderation_audit_actor_id_fkey,
  DROP CONSTRAINT user_moderation_audit_target_id_fkey;

ALTER TABLE identity.user_moderation_idempotency
  DROP CONSTRAINT user_moderation_idempotency_actor_id_fkey,
  DROP CONSTRAINT user_moderation_idempotency_target_id_fkey;
