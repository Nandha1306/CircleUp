CREATE TABLE media.folders (
  id uuid PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES media.albums(group_id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  cover_photo_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (group_id, id)
);
CREATE INDEX media_folders_page ON media.folders(group_id, created_at, id) WHERE deleted_at IS NULL;
ALTER TABLE media.photo_reservations ADD COLUMN folder_id uuid;
ALTER TABLE media.photo_reservations ADD CONSTRAINT photo_folder_group_fk
  FOREIGN KEY (group_id, folder_id) REFERENCES media.folders(group_id, id);
CREATE INDEX media_photos_folder_page ON media.photo_reservations(group_id, folder_id, created_at DESC, id DESC)
  WHERE status IN ('submitted','ready','rejected');
CREATE TABLE media.folder_receipts (
  actor_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  operation text NOT NULL,
  request_hash text NOT NULL,
  group_id uuid NOT NULL,
  folder_id uuid,
  PRIMARY KEY(actor_id, idempotency_key)
);
