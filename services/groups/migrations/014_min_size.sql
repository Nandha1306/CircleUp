-- Lower the smallest working circle from 3 to 2, only where no admin has ever changed the rule.
WITH old AS (
 SELECT revision,settings FROM group_scoped_policy
 WHERE scope='global' AND revision=1 AND settings->>'groupMin'='3' FOR UPDATE
), updated AS (
 UPDATE group_scoped_policy p
 SET revision=nextval('group_policy_revision_seq'),settings=jsonb_set(p.settings,'{groupMin}','2')
 FROM old WHERE p.scope='global' RETURNING p.revision,p.settings
)
INSERT INTO group_scoped_history(scope,revision,actor_id,reason,before_values,after_values)
SELECT 'global',u.revision,'00000000-0000-0000-0000-000000000000','Default minimum circle size is now 2',
 jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||o.revision,'values',o.settings),
 jsonb_build_object('scope',jsonb_build_object('type','global'),'version','v'||u.revision,'values',u.settings)
FROM old o,updated u;
