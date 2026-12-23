-- One row for each person who said no. Joining later removes the row.
CREATE TABLE call_declines (
 call_id uuid NOT NULL REFERENCES calls(id),
 user_id uuid NOT NULL,
 declined_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (call_id, user_id)
);
