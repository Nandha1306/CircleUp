# Groups runtime

The API listens on 8102; membership RPC listens on 9102.

Membership RPC uses validated client certificates from `/run/tls` in deployment.
`GROUPS_MEMBERSHIP_TLS_DIR` selects another mounted directory containing `ca.pem`,
`key.pem` and `cert.pem`. Setting it also enables mTLS in local mode; without it,
explicit non-production `CIRCLEUP_LOCAL=1` permits the existing loopback fixture.

For real member mode copy config.example.env into ignored .env.groups.local and replace
database placeholders locally. MEMBER_JWT_* must match Identity's public token configuration.
This enables verified member routes, rejects local fixture tokens and does not grant admin access.
Real joins require the configured Identity eligibility RPC and Groups' client certificate.

Run pnpm groups:migrate before pnpm groups:serve. Migrations are explicit, owner-aware and
versioned; existing tables are adopted only after shape probes. Run pnpm groups:publish in
a separate terminal after configuring .env.events.local. Membership changes and their stable
event IDs commit together in group_event_outbox. Failed publication retries without undoing
the user's completed business transaction. Realtime consumes groups.events through realtime:groups.

In service images run node migrate.mjs groups once, node server.mjs for the API, and
node publisher.mjs groups in a separate worker container using the same Groups database role.
Do not give Realtime that role: it consumes the stream and its own replay cache.

Local fixture mode without MEMBER_JWT_PUBLIC_KEY_FILE remains available only with
CIRCLEUP_LOCAL=1 outside production. The member UI requires HTTPS for Identity's secure cookie.
See [producer logic](../../learning/services/realtime/09-producers-and-member-access.md)
and [screen setup](../../learning/services/realtime/10-member-screens-and-verification.md).
