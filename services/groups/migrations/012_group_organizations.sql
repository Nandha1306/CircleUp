-- Who put a circle in an organization, moved it or took it out, and why.
CREATE TABLE group_organization_audit (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  actor_id UUID NOT NULL,
  reason TEXT NOT NULL,
  previous_organization_id UUID,
  next_organization_id UUID,
  previous_region CHAR(2) NOT NULL,
  next_region CHAR(2) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (previous_organization_id IS DISTINCT FROM next_organization_id)
);

CREATE INDEX idx_group_organization_audit_group_created
  ON group_organization_audit(group_id, created_at DESC);

-- The student list reads the school circles of one organization.
CREATE INDEX idx_groups_organization
  ON groups(organization_id, created_at DESC, id DESC)
  WHERE organization_id IS NOT NULL;
