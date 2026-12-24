-- Every accepted request has exactly one outbox row. Include published rows:
-- acknowledging the message must never free a slot in the rolling minute.
CREATE INDEX event_announce_group_rate
  ON event_announce_outbox ((payload->'data'->>'groupId'), created_at)
  WHERE payload->>'type' = 'event.announce_requested';
