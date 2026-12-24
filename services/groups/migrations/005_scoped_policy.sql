CREATE TABLE group_scoped_policy (
 scope text PRIMARY KEY, revision bigint NOT NULL, settings jsonb NOT NULL
);
INSERT INTO group_scoped_policy SELECT 'global',revision,jsonb_build_object(
 'groupMin',min_size,'groupMax',max_size,'joinAgeMin',min_age,'joinAgeMax',max_age) FROM group_policy;
CREATE TABLE group_scoped_history (
 scope text NOT NULL, revision bigint NOT NULL, actor_id uuid NOT NULL,
 reason text NOT NULL, before_values jsonb NOT NULL, after_values jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(scope,revision)
);
INSERT INTO group_scoped_history(scope,revision,actor_id,reason,before_values,after_values)
SELECT 'global',revision,'00000000-0000-0000-0000-000000000000','Migrated snapshot (previous values unavailable)',
 jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||revision,'values',settings),
 jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||revision,'values',settings)
FROM group_scoped_policy;
CREATE TABLE group_policy_receipts (
 actor uuid NOT NULL, key text NOT NULL, hash text NOT NULL, response jsonb NOT NULL, PRIMARY KEY(actor,key)
);

CREATE SEQUENCE group_policy_revision_seq;
SELECT setval('group_policy_revision_seq',GREATEST((SELECT revision FROM group_scoped_policy WHERE scope='global'),1),true);
CREATE FUNCTION group_effective_policy(region text, organization text)
RETURNS TABLE(settings jsonb, revision bigint) LANGUAGE sql STABLE AS $$
 SELECT p.settings,p.revision FROM group_scoped_policy p
 WHERE p.scope IN ('global','region:'||region,'organization:'||lower(organization))
 ORDER BY CASE p.scope WHEN 'global' THEN 0 WHEN 'region:'||region THEN 1 ELSE 2 END DESC LIMIT 1
$$;
ALTER TABLE group_scoped_policy ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;

ALTER TABLE group_scoped_history ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;

-- Preserve earlier global edits made before scoped policy storage was introduced.
INSERT INTO group_scoped_history(scope,revision,actor_id,reason,before_values,after_values,created_at)
SELECT 'global',h.revision,h.actor_id,'Migrated snapshot (previous values unavailable): '||h.reason,
 jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||h.revision,'values',h.policy_values),
 jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||h.revision,'values',h.policy_values),h.changed_at
FROM group_policy_history h WHERE NOT EXISTS(SELECT 1 FROM group_scoped_history n WHERE n.scope='global' AND n.revision=h.revision);

UPDATE group_scoped_history n SET actor_id=h.actor_id,
 reason='Migrated snapshot (previous values unavailable): '||h.reason,created_at=h.changed_at
FROM group_policy_history h WHERE n.scope='global' AND n.revision=h.revision;
