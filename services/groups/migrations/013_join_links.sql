-- One reusable invitation link per circle. Only the token's hash is stored.
CREATE TABLE group_join_links (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 group_id uuid NOT NULL REFERENCES groups(id),
 token_hash text NOT NULL UNIQUE,
 created_by uuid NOT NULL,
 needs_approval boolean NOT NULL DEFAULT true,
 use_count int NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
 revoked_at timestamptz
);
CREATE UNIQUE INDEX group_join_links_active ON group_join_links(group_id) WHERE revoked_at IS NULL;

-- A person who used the link and waits for the owner; not a membership yet.
CREATE TABLE group_join_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 group_id uuid NOT NULL REFERENCES groups(id),
 user_id uuid NOT NULL,
 link_id uuid NOT NULL REFERENCES group_join_links(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(),
 decided_by uuid,
 decided_at timestamptz
);
CREATE UNIQUE INDEX group_join_requests_open ON group_join_requests(group_id,user_id) WHERE status='pending';
