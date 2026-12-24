-- One row is one request from a teen to one parent email, kept after it ends.
CREATE TABLE identity.guardian_links (
  id uuid PRIMARY KEY,
  child_id uuid NOT NULL REFERENCES identity.accounts(id) ON DELETE CASCADE,
  guardian_email text NOT NULL CHECK (char_length(guardian_email) BETWEEN 3 AND 254),
  -- Unknown until the owner of guardian_email signs in and answers.
  guardian_id uuid REFERENCES identity.accounts(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('PENDING','ACTIVE','DECLINED','CANCELLED','WITHDRAWN','EXPIRED')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  CHECK (guardian_id <> child_id),
  CHECK (status NOT IN ('ACTIVE','DECLINED','WITHDRAWN') OR guardian_id IS NOT NULL)
);
-- A teen can have only one open request or link for the same parent.
CREATE UNIQUE INDEX guardian_links_open ON identity.guardian_links(child_id, guardian_email)
  WHERE status IN ('PENDING','ACTIVE');
CREATE INDEX guardian_links_child ON identity.guardian_links(child_id, created_at);
CREATE INDEX guardian_links_email ON identity.guardian_links(guardian_email) WHERE status = 'PENDING';
CREATE INDEX guardian_links_guardian ON identity.guardian_links(guardian_id) WHERE status = 'ACTIVE';

-- Proof of what the parent decided, when, and which consent text they saw.
CREATE TABLE identity.guardian_consents (
  id uuid PRIMARY KEY,
  link_id uuid NOT NULL REFERENCES identity.guardian_links(id) ON DELETE CASCADE,
  guardian_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('GRANTED','DECLINED','WITHDRAWN')),
  consent_version text CHECK (char_length(consent_version) BETWEEN 1 AND 40),
  request_id text NOT NULL,
  created_at timestamptz NOT NULL,
  CHECK (action <> 'GRANTED' OR consent_version IS NOT NULL)
);
CREATE INDEX guardian_consents_link ON identity.guardian_consents(link_id, created_at);

-- A consent record is evidence: a later decision adds a row instead of editing this one.
CREATE FUNCTION identity.keep_guardian_consent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'guardian consent records cannot be changed';
END $$;
CREATE TRIGGER guardian_consents_no_update BEFORE UPDATE ON identity.guardian_consents
  FOR EACH ROW EXECUTE FUNCTION identity.keep_guardian_consent();
