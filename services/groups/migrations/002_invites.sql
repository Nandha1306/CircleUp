BEGIN;
CREATE TABLE group_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 min_size integer NOT NULL CHECK(min_size >= 1),
 max_size integer NOT NULL CHECK(max_size >= min_size),
 min_age integer NOT NULL CHECK(min_age >= 18),
 max_age integer NOT NULL CHECK(max_age BETWEEN min_age AND 120)
);
INSERT INTO group_policy VALUES(true,3,20,18,120);
CREATE TABLE group_invites (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 group_id uuid NOT NULL REFERENCES groups(id),
 channel text NOT NULL CHECK(channel IN ('link','email','phone')),
 recipient text,
 token_hash text UNIQUE NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',
 decision text CHECK(decision IN ('accept','decline')),
 decided_by uuid,
 CHECK((channel='link')=(recipient IS NULL)),
 CHECK((decision IS NULL)=(decided_by IS NULL))
);
COMMIT;
