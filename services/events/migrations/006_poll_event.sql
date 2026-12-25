ALTER TABLE events ADD COLUMN source_poll_id uuid REFERENCES group_polls(id);
CREATE UNIQUE INDEX events_source_poll_unique ON events(source_poll_id) WHERE source_poll_id IS NOT NULL;
