-- Lists that admins keep for everybody: recommended places, regions and organizations.
CREATE TABLE regions (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z]{2}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80)
);
INSERT INTO regions(code, name) VALUES ('IN', 'India');

CREATE TABLE organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  region text NOT NULL REFERENCES regions(code)
);
CREATE UNIQUE INDEX organizations_name ON organizations(region, lower(name));

CREATE TABLE places (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  address text NOT NULL CHECK (char_length(address) BETWEEN 1 AND 110),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  active boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX places_name ON places(lower(name), lower(address));

-- Who changed one of these lists. Rows are only ever added.
CREATE TABLE catalog_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL,
  action text NOT NULL,
  resource_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- One log for the Audit page.
CREATE VIEW admin_audit AS
  SELECT id, actor_id, 'report.' || decision AS action, report_id::text AS resource_id, created_at, reason
  FROM report_decisions
  UNION ALL
  SELECT id, actor_id, action, resource_id, created_at, NULL FROM catalog_changes;
