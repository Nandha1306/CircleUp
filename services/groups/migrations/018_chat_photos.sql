-- A message may carry one album photo. Media still decides who can open it.
ALTER TABLE group_messages ADD COLUMN photo_id uuid;
ALTER TABLE group_messages DROP CONSTRAINT group_messages_body_check;
ALTER TABLE group_messages ADD CONSTRAINT group_messages_body_check
  CHECK (length(body) <= 2000 AND (length(body) >= 1 OR photo_id IS NOT NULL));
