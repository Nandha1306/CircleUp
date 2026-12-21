
BEGIN;

CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    group_id UUID,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user
ON notifications (user_id, created_at DESC, id DESC);


CREATE TABLE IF NOT EXISTS notification_preferences (
    user_id UUID PRIMARY KEY,
    email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    push_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    muted_group_ids UUID[] NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


CREATE TABLE IF NOT EXISTS notification_devices (
    device_id UUID PRIMARY KEY,
    user_id UUID NOT NULL,
    platform TEXT NOT NULL,
    token TEXT,
    endpoint TEXT,
    p256dh TEXT,
    auth TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT valid_platform
        CHECK (platform IN ('web', 'android', 'ios')),

    CONSTRAINT valid_device_credentials
        CHECK (
            (
                platform = 'web'
                AND endpoint IS NOT NULL
                AND p256dh IS NOT NULL
                AND auth IS NOT NULL
                AND token IS NULL
            )
            OR
            (
                platform IN ('android', 'ios')
                AND token IS NOT NULL
                AND CHAR_LENGTH(token) BETWEEN 16 AND 512
                AND endpoint IS NULL
                AND p256dh IS NULL
                AND auth IS NULL
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_devices_user
ON notification_devices (user_id);

COMMIT;
