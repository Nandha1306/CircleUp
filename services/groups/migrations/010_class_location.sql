-- A parent's yes to the teacher seeing their teen's position in one school class.
CREATE TABLE class_location_consents (
  group_id uuid NOT NULL REFERENCES groups(id),
  child_id uuid NOT NULL,
  parent_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, child_id)
);
CREATE INDEX class_location_consents_people ON class_location_consents(child_id, parent_id);
