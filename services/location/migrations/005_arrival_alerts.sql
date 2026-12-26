BEGIN;

CREATE TABLE location_arrival_alerts (
  share_id uuid PRIMARY KEY REFERENCES location_shares(id),
  group_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  pin_id uuid NOT NULL,
  destination jsonb NOT NULL,
  destination_label text NOT NULL,
  consented_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reached_at timestamptz,
  revoked_at timestamptz,
  event_id uuid UNIQUE,
  CHECK ((reached_at IS NULL) = (event_id IS NULL))
);

CREATE INDEX location_arrival_alerts_pending
  ON location_arrival_alerts(group_id, share_id)
  WHERE reached_at IS NOT NULL AND revoked_at IS NULL;

COMMIT;
