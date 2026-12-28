-- When Groups asked Notifications to email this invitation; empty when no email was requested.
ALTER TABLE group_invites ADD COLUMN email_queued_at timestamptz;
-- Both daily email limits count recent rows only.
CREATE INDEX group_invites_emailed_group ON group_invites(group_id,email_queued_at) WHERE email_queued_at IS NOT NULL;
-- "Invitations for you" and the per-address limit both search by address.
CREATE INDEX group_invites_recipient ON group_invites(recipient) WHERE channel='email';
