CREATE SCHEMA IF NOT EXISTS media;

CREATE TABLE IF NOT EXISTS media.albums (
  group_id uuid PRIMARY KEY,
  used_bytes bigint NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0)
);

CREATE TABLE IF NOT EXISTS media.photo_reservations (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES media.albums(group_id),
  uploader_id uuid NOT NULL,
  bytes bigint NOT NULL CHECK (bytes > 0),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp')),
  caption text CHECK (length(caption) BETWEEN 1 AND 200),
  object_key text NOT NULL UNIQUE CHECK (object_key LIKE 'private/%'),
  upload_token text NOT NULL,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','expired','submitted','ready','rejected')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 512),
  request_hash text NOT NULL,
  UNIQUE (uploader_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS photo_reservations_expiry ON media.photo_reservations(expires_at)
  WHERE status = 'reserved';
