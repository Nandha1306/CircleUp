-- A current parent can hand their link to another adult; the new request remembers which link it replaces.
ALTER TABLE identity.guardian_links
  ADD COLUMN replaces_id uuid REFERENCES identity.guardian_links(id) ON DELETE SET NULL,
  ADD CONSTRAINT guardian_links_replaces_other CHECK (replaces_id <> id);
-- One open handover per link.
CREATE UNIQUE INDEX guardian_links_handover ON identity.guardian_links(replaces_id)
  WHERE status = 'PENDING';
