CREATE SEQUENCE location_policy_revision_seq;
SELECT setval('location_policy_revision_seq', GREATEST((SELECT max(version) FROM location_policy),1),true);
CREATE TABLE location_policy_history (
 scope text NOT NULL, version integer NOT NULL, actor uuid NOT NULL, reason text NOT NULL,
 before_values jsonb NOT NULL, after_values jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(scope,version)
);
INSERT INTO location_policy_history(scope,version,actor,reason,before_values,after_values)
SELECT scope,version,'00000000-0000-0000-0000-000000000000','Migrated snapshot (previous values unavailable)',
 jsonb_build_object('scope',CASE WHEN scope='global' THEN jsonb_build_object('type','global') ELSE jsonb_build_object('type',split_part(scope,':',1),'id',split_part(scope,':',2)) END,'version','v'||version,'values',settings),
 jsonb_build_object('scope',CASE WHEN scope='global' THEN jsonb_build_object('type','global') ELSE jsonb_build_object('type',split_part(scope,':',1),'id',split_part(scope,':',2)) END,'version','v'||version,'values',settings)
FROM location_policy;
CREATE TABLE location_policy_ids (scope text PRIMARY KEY, id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid());
INSERT INTO location_policy_ids(scope) SELECT scope FROM location_policy;

ALTER TABLE location_policy_history ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;

INSERT INTO location_policy_history(scope,version,actor,reason,before_values,after_values,created_at)
SELECT a.scope,a.version,CASE WHEN a.actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 THEN a.actor::uuid ELSE '00000000-0000-0000-0000-000000000000'::uuid END,'Migrated snapshot (previous values unavailable): '||a.reason,
 jsonb_build_object('scope',CASE WHEN a.scope='global' THEN jsonb_build_object('type','global') ELSE jsonb_build_object('type',split_part(a.scope,':',1),'id',split_part(a.scope,':',2)) END,'version','v'||a.version,'values',a.settings),
 jsonb_build_object('scope',CASE WHEN a.scope='global' THEN jsonb_build_object('type','global') ELSE
 jsonb_build_object('type',split_part(a.scope,':',1),'id',split_part(a.scope,':',2)) END,'version','v'||a.version,'values',a.settings),a.changed_at
FROM location_audit a WHERE NOT EXISTS(SELECT 1 FROM location_policy_history h WHERE h.scope=a.scope AND h.version=a.version);

UPDATE location_policy_history h SET actor=CASE WHEN a.actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 THEN a.actor::uuid ELSE '00000000-0000-0000-0000-000000000000'::uuid END,
 reason='Migrated snapshot (previous values unavailable): '||a.reason,created_at=a.changed_at
FROM location_audit a WHERE h.scope=a.scope AND h.version=a.version;
