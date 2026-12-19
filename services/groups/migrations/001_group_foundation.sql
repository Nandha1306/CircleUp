BEGIN;

CREATE TABLE groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    name TEXT NOT NULL CHECK (
        length(trim(name)) > 0
        AND length(name) <= 100
    ),

    region TEXT NOT NULL,

    organization_id UUID,

    currency TEXT NOT NULL DEFAULT 'INR'
        CHECK (currency ~ '^[A-Z]{3}$'),

    is_disabled BOOLEAN NOT NULL DEFAULT FALSE,

    membership_revision BIGINT NOT NULL DEFAULT 1
        CHECK (membership_revision >= 1),

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE memberships (
    group_id UUID NOT NULL REFERENCES groups(id),

    user_id UUID NOT NULL,

    role TEXT NOT NULL
        CHECK (role IN ('owner', 'member')),

    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'left', 'removed')),

    joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (group_id, user_id)
);

CREATE UNIQUE INDEX idx_groups_active_owner
    ON memberships(group_id)
    WHERE role = 'owner' AND status = 'active';

CREATE INDEX idx_memberships_active_user
    ON memberships(user_id)
    WHERE status = 'active';

CREATE INDEX idx_memberships_active_group
    ON memberships(group_id)
    WHERE status = 'active';

COMMIT;