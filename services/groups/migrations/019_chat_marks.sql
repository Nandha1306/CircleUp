-- The last message each person has read, by its rising number, so it still works after that message is deleted.
CREATE TABLE chat_reads (
  group_id uuid NOT NULL REFERENCES groups(id),
  user_id uuid NOT NULL,
  seq bigint NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

-- Who is writing now. A row stops counting once its time has passed.
CREATE TABLE chat_typing (
  group_id uuid NOT NULL REFERENCES groups(id),
  user_id uuid NOT NULL,
  until timestamptz NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
