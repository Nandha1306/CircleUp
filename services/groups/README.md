# Groups runtime

The API listens on 8102; membership RPC listens on 9102.

Membership RPC uses validated client certificates from `/run/tls` in deployment.
`GROUPS_MEMBERSHIP_TLS_DIR` selects another mounted directory containing `ca.pem`,
`key.pem` and `cert.pem`. Setting it also enables mTLS in local mode; without it,
explicit non-production `CIRCLEUP_LOCAL=1` permits the existing loopback fixture.

`ListEligibleGroupMembers` additionally requires the explicit
`GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS` allowlist. Set it to the
comma-separated, colon-separated SHA-256 fingerprints of the authorized Events
and Notifications client certificates. A missing allowlist denies this method
to all callers; malformed entries prevent the RPC server from starting.
`CheckMembership` retains its existing access behavior. See the
[member-list RPC lesson](../../learning/groups/09-eligible-member-list-rpc.md)
for its input validation, group eligibility and pagination contract.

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

## Roster invitation groups (APP-US-019 foundation)

POST /v1/groups/roster accepts a name and an email roster. The shared Groups
screen previews recipients before confirmation. One transaction creates the group,
owner membership and all recipient-bound invitations. Duplicates, the owner's
email and rosters exceeding policy capacity are rejected. Recipients must accept.

Returned links require manual private sharing. This does not send mail, import
CSV columns, authorize teachers or implement guardian consent. After an interrupted
creation request, inspect the group list before retrying.
See [the roster guide](../../learning/groups/01-roster-groups.md).
