INSERT INTO media.policy_audit(id,policy_id,actor_id,request_id,reason,before_values,after_values,revision)
SELECT gen_random_uuid(),p.id,'00000000-0000-0000-0000-000000000000','migration','Migrated snapshot (previous values unavailable)',
 jsonb_build_object('scope',CASE WHEN p.scope_type='global' THEN jsonb_build_object('type','global') ELSE jsonb_build_object('type',p.scope_type,'id',p.scope_id) END,'version','v'||p.revision,'values',
 jsonb_build_object('enabled',COALESCE(p.enabled,g.enabled),'imageMaxBytes',COALESCE(p.image_max_bytes,g.image_max_bytes),'groupStorageMaxBytes',COALESCE(p.group_storage_max_bytes,g.group_storage_max_bytes))),
 jsonb_build_object('scope',CASE WHEN p.scope_type='global' THEN jsonb_build_object('type','global') ELSE jsonb_build_object('type',p.scope_type,'id',p.scope_id) END,'version','v'||p.revision,'values',
 jsonb_build_object('enabled',COALESCE(p.enabled,g.enabled),'imageMaxBytes',COALESCE(p.image_max_bytes,g.image_max_bytes),'groupStorageMaxBytes',COALESCE(p.group_storage_max_bytes,g.group_storage_max_bytes))),p.revision
FROM media.policies p CROSS JOIN media.policies g WHERE g.scope_type='global' AND NOT EXISTS(SELECT 1 FROM media.policy_audit a WHERE a.policy_id=p.id AND a.revision=p.revision);
CREATE SEQUENCE media.policy_revision_seq;
SELECT setval('media.policy_revision_seq',GREATEST((SELECT max(revision) FROM media.policies),1),true);
