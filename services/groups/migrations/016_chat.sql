-- Text chat of a circle. Deleting a message removes its row, so no copy of the text stays behind.
CREATE TABLE group_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Rises with every message. Times can be equal, so this number orders the pages.
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  group_id uuid NOT NULL REFERENCES groups(id),
  sender_id uuid NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  -- Sending again with the same key returns the first message instead of adding a second one.
  request_key text NOT NULL CHECK (length(request_key) BETWEEN 16 AND 512),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_id, sender_id, request_key)
);
CREATE INDEX group_messages_page ON group_messages(group_id, seq DESC);
CREATE INDEX group_messages_sender ON group_messages(sender_id, created_at DESC);
