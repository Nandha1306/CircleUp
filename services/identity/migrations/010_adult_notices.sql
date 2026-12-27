-- One row per account that has already been handled by the "you are now 18" job.
CREATE TABLE identity.adult_notices (
  account_id uuid PRIMARY KEY REFERENCES identity.accounts(id) ON DELETE CASCADE,
  -- Empty for members who were already 18 when this table was added; they get no event.
  event_id uuid UNIQUE,
  recorded_at timestamptz NOT NULL DEFAULT now()
);

-- Members who are already adults must not get a late notice.
INSERT INTO identity.adult_notices(account_id)
SELECT a.id
FROM identity.accounts a
WHERE a.date_of_birth <= (now() AT TIME ZONE 'UTC')::date - interval '18 years'
  AND EXISTS (SELECT 1 FROM identity.guardian_links l WHERE l.child_id = a.id);

-- This event is about an account, not a login, so it has no session.
ALTER TABLE identity.event_outbox
  ALTER COLUMN session_id DROP NOT NULL,
  ADD CONSTRAINT event_outbox_session_required
    -- "=" would give NULL for a payload without a type, and a CHECK accepts NULL.
    CHECK (session_id IS NOT NULL OR payload->>'type' IS NOT DISTINCT FROM 'member.became_adult');
