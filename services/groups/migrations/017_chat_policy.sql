-- Chat starts available for every existing policy scope; admins can opt out explicitly.
UPDATE group_scoped_policy
SET settings = jsonb_set(settings, '{chatEnabled}', 'true'::jsonb, true)
WHERE NOT (settings ? 'chatEnabled');
