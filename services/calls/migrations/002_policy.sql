CREATE TABLE call_scoped_policy (
 scope text PRIMARY KEY,
 revision bigint NOT NULL,
 settings jsonb NOT NULL,
 id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE
);
INSERT INTO call_scoped_policy(scope,revision,settings)
VALUES ('global', 1, '{"enabled":true,"callMaxParticipants":8,"callMaxSeconds":3600}');

CREATE TABLE call_scoped_history (
 scope text NOT NULL,
 revision bigint NOT NULL,
 actor_id uuid NOT NULL,
 reason text NOT NULL,
 before_values jsonb NOT NULL,
 after_values jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
 PRIMARY KEY (scope, revision)
);

CREATE TABLE call_policy_receipts (
 actor uuid NOT NULL,
 key text NOT NULL,
 hash text NOT NULL,
 response jsonb NOT NULL,
 PRIMARY KEY (actor, key)
);

CREATE SEQUENCE call_policy_revision_seq;
SELECT setval('call_policy_revision_seq', 1, true);

-- The most specific scope wins: organization, then region, then global.
CREATE FUNCTION call_effective_policy(region text, organization text)
RETURNS TABLE(settings jsonb, revision bigint) LANGUAGE sql STABLE AS $$
 SELECT p.settings, p.revision FROM call_scoped_policy p
 WHERE p.scope IN ('global', 'region:'||region, 'organization:'||lower(organization))
 ORDER BY CASE p.scope WHEN 'global' THEN 0 WHEN 'region:'||region THEN 1 ELSE 2 END DESC
 LIMIT 1
$$;
