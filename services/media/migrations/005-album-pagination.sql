-- Match the keyset cursor order and avoid scanning another group's photos.
CREATE INDEX photo_reservations_album_page ON media.photo_reservations
  (group_id, created_at DESC, id DESC)
  WHERE status IN ('submitted','ready','rejected');
