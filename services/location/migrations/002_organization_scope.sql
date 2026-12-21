-- Run with Location stopped. Conflicting settings need an explicit decision.
BEGIN;
LOCK TABLE location_policy IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT lower(scope) FROM location_policy
    WHERE scope LIKE 'organization:%'
    GROUP BY lower(scope) HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate organization policies differ in case. Reconcile before retrying.';
  END IF;
END $$;

UPDATE location_policy SET scope = lower(scope)
WHERE scope LIKE 'organization:%' AND scope <> lower(scope);

-- Old audit entries retain the spelling that was submitted. Revoke any
-- previously missed shares before allowing traffic on the new version.
WITH revoked AS (
  UPDATE location_shares s SET stopped = true
  FROM location_policy p
  WHERE p.scope = 'organization:' || lower(s.org)
    AND (p.settings->>'enabled')::boolean = false
  RETURNING s.id
)
DELETE FROM location_points WHERE share IN (SELECT id FROM revoked);

DELETE FROM location_pins pin USING location_policy p
WHERE p.scope = 'organization:' || lower(pin.org)
  AND (p.settings->>'enabled')::boolean = false;
COMMIT;
