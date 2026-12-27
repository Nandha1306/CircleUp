-- Finds the last edit notice of one event without reading the whole outbox.
CREATE INDEX event_update_notice_rate
  ON event_announce_outbox ((payload->'data'->>'eventId'), created_at)
  WHERE payload->>'type' = 'event.updated';
