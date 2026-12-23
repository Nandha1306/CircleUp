CREATE TABLE calls (
 id uuid PRIMARY KEY,
 group_id uuid NOT NULL,
 region text NOT NULL,
 organization_id uuid,
 mode text NOT NULL CHECK (mode IN ('audio','video')),
 status text NOT NULL CHECK (status IN ('ringing','active','ended')),
 started_by uuid NOT NULL,
 max_participants integer NOT NULL CHECK (max_participants BETWEEN 1 AND 100),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 ended_at timestamptz,
 end_reason text,
 room_deleted boolean NOT NULL DEFAULT false
);
-- The database itself guarantees at most one live call for each group.
CREATE UNIQUE INDEX calls_one_live_per_group ON calls(group_id) WHERE status <> 'ended';
CREATE INDEX calls_room_cleanup ON calls(ended_at) WHERE status = 'ended' AND NOT room_deleted;

CREATE TABLE call_participants (
 call_id uuid NOT NULL REFERENCES calls(id),
 user_id uuid NOT NULL,
 joined_at timestamptz NOT NULL DEFAULT now(),
 left_at timestamptz,
 last_seen_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (call_id, user_id)
);

-- Idempotency receipts hold only a fingerprint and the call id, never a room token.
CREATE TABLE call_receipts (
 actor uuid NOT NULL,
 operation text NOT NULL,
 key text NOT NULL,
 hash text NOT NULL,
 call_id uuid NOT NULL REFERENCES calls(id),
 PRIMARY KEY (actor, operation, key)
);
