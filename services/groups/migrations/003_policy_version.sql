BEGIN;
-- Preserve the initial policy for existing local databases.
ALTER TABLE group_policy ADD COLUMN revision bigint NOT NULL DEFAULT 1;
CREATE TABLE group_policy_history (
 revision bigint PRIMARY KEY,
 actor_id uuid NOT NULL,
 reason text NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 400),
 policy_values jsonb NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
