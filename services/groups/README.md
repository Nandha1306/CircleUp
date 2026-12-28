# Groups runtime

The API listens on 8102; membership RPC listens on 9102.

Membership RPC uses validated client certificates from `/run/tls` in deployment.
`GROUPS_MEMBERSHIP_TLS_DIR` selects another mounted directory containing `ca.pem`,
`key.pem` and `cert.pem`. Both private RPC methods require mTLS and a method-specific
certificate allowlist, including in local mode. Use the disposable local workload
certificates; an unauthenticated loopback client is rejected.

`ListEligibleGroupMembers` additionally requires the explicit
`GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS` allowlist. Set it to the
comma-separated, colon-separated SHA-256 fingerprints of the authorized Events
and Notifications client certificates. A missing allowlist denies this method
to all callers; malformed entries prevent the RPC server from starting.
`CheckMembership` separately requires
`GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS`, listing only the workloads that
need membership rechecks. Existing callers include Events, Expenses, Calls,
Realtime and Location; authorize only callers that are enabled in the deployment.
A certificate authorized for one method is not implicitly authorized for the other. See the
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

For direct invitation email delivery, set GROUPS_INVITE_EMAIL_CLIENT_FINGERPRINTS to the Notifications client certificate fingerprint. The method allowlist is separate from GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS.
## Organization assignment

Groups reads organization names and regions through Admin's private gRPC service. In deployment set GROUPS_ADMIN_ORGANIZATION_TARGET and GROUPS_ADMIN_ORGANIZATION_TLS_DIR. Admin must explicitly enable ADMIN_ORGANIZATION_RPC_ENABLED=1, mount the RPC certificate under ADMIN_ORGANIZATION_RPC_TLS_DIR (default /run/tls), and set ADMIN_ORGANIZATION_GROUPS_CLIENT_FINGERPRINTS. The Admin RPC defaults to port 9112. Missing configuration fails closed. Local app mode injects the real Admin pool through the launcher.
