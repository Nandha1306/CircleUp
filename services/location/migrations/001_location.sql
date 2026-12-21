BEGIN;
CREATE TABLE location_policy (
 scope text PRIMARY KEY, version integer NOT NULL, settings jsonb NOT NULL
);
INSERT INTO location_policy VALUES ('global',1,'{"enabled":true,"maxShareSeconds":900,"pinLifetimeSeconds":86400}');
CREATE TABLE location_audit (
 scope text, version integer, reason text NOT NULL, actor text NOT NULL,
 settings jsonb NOT NULL, changed_at timestamptz DEFAULT now(), PRIMARY KEY(scope,version)
);
CREATE TABLE location_outbox (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), payload jsonb NOT NULL, created_at timestamptz DEFAULT now()
);
-- Keep request fingerprints independent of expiring coordinates.
CREATE TABLE location_requests (
 actor text, operation text, key text, fingerprint text NOT NULL, result jsonb NOT NULL,
 PRIMARY KEY(actor,operation,key)
);
CREATE TABLE location_shares (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), gid uuid NOT NULL, uid uuid NOT NULL,
 region text, org text, ends timestamptz NOT NULL, stopped boolean DEFAULT false NOT NULL,
 seq bigint DEFAULT -1 NOT NULL
);
CREATE UNIQUE INDEX one_live_share ON location_shares(gid,uid) WHERE NOT stopped;
-- Latest values are disposable. A database crash must never restore an older point.
CREATE UNLOGGED TABLE location_points (
 share uuid PRIMARY KEY REFERENCES location_shares(id), point jsonb NOT NULL, expires timestamptz NOT NULL
);
CREATE TABLE location_pins (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), gid uuid NOT NULL, uid uuid NOT NULL,
 region text, org text, position jsonb NOT NULL, expires timestamptz NOT NULL
);
CREATE INDEX pins_by_group ON location_pins(gid,expires);
COMMIT;
