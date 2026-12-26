# 09 · Paginated eligible-member RPC

Previous: [Share invitations by phone and email](08-sharing-invitations.md)

Next: [Group event announcements](../notifications/04-announcements.md)

## Before and after

Before this change, Notifications had a `currentMembers(groupId)` interface
but Groups had no internal RPC to supply its results. Now
`MembershipService.ListEligibleGroupMembers` returns only user IDs, in stable
pages. The production Notifications worker still needs its client connection,
certificate allowlist configuration and pagination loop wired; the local
launcher keeps using its existing member-only HTTP roster fixture.

The flow is:

1. A service connects to Groups over mutual TLS (mTLS). Both servers validate
   the other side's certificate.
2. Groups chooses an explicit SHA-256 fingerprint allowlist for the invoked
   method: `GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS` for
   `ListEligibleGroupMembers`, or
   `GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS` for `CheckMembership`.
   Request metadata cannot claim a workload identity, and permission for one
   method does not imply permission for the other.
3. Groups validates the group UUID, page size and continuation token.
4. PostgreSQL decides if the group is enabled and has reached the effective
   `groupMin`. If it is disabled or still forming, the RPC succeeds with an
   empty page. An unknown group is a `NOT_FOUND` error.
5. Active membership UUIDs are sorted and returned. The next request resumes
   after the last ID in the prior page.

## Contract and access check

The proto request has `group_id`, `page_size`, `page_token` and optional
`include_forming`; the response has only `user_ids` and `next_page_token`.
Page sizes must be from 1 to 200. `include_forming` defaults to `false`,
preserving existing callers that require the group to meet `groupMin`. Only
trusted inbox callers (such as Notifications' poll closure consumer) send
`include_forming: true` so active members of a non-disabled forming circle
still receive closed-poll notifications. Disabled circles remain excluded in
both modes, and only `status='active'` memberships are returned.

The token is a base64url-encoded, versioned cursor bound to its group **and**
mode: `v1:<groupId>:<userId>` for normal mode and `v2:<groupId>:<userId>` for
`include_forming` mode. A token from one mode cannot be replayed in the other.
Clients should treat it as opaque and pass it back unchanged.

The server parses both method-specific certificate allowlists before it starts.
Each setting accepts only colon-separated SHA-256 fingerprints:

```ts
const fingerprintPattern = /^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i;

function allowedClientFingerprints(variable: string) {
  const configured = process.env[variable];
  if (!configured?.trim()) return new Set<string>();

  const fingerprints = configured.split(',').map(value => value.trim());
  if (fingerprints.some(value => !fingerprintPattern.test(value))) {
    throw new Error(`Invalid ${variable} certificate fingerprint configuration`);
  }

  return new Set(
    fingerprints.map(value => value.replaceAll(':', '').toUpperCase()),
  );
}
```

`variable` selects the method-specific environment key, while `split(',')`
supports multiple workloads for that one method. The regular expression
accepts a full 32-byte SHA-256 fingerprint with colon separators. Any malformed
value stops startup instead of being silently ignored; an absent setting
produces an empty allowlist, which denies that method to every caller.
For member-list calls, the configured values belong to Events and Notifications
workload certificates. For membership checks, list each enabled caller that
needs a live membership recheck. Existing callers include Events, Expenses,
Calls, Realtime and Location; configure only the workloads enabled in that
deployment. Keep real fingerprints in deployment configuration, never source
code or request metadata.

## Eligibility query and keyset pages

The query evaluates the effective group policy and joins only active
memberships. `groupMin` is the project policy's minimum size for an active
group, and the owner's active membership counts toward it:

```sql
WITH eligible_group AS (
  SELECT g.id,
         NOT g.is_disabled
           AND (SELECT count(*) FROM memberships
                WHERE group_id=g.id AND status='active')
               >= (p.settings->>'groupMin')::int AS eligible
  FROM groups g
  CROSS JOIN LATERAL group_effective_policy(g.region,g.organization_id::text) p
  WHERE g.id=$1::uuid
)
SELECT eligible_group.eligible, page.user_id::text AS "userId"
FROM eligible_group
LEFT JOIN LATERAL (
  SELECT m.user_id
  FROM memberships m
  WHERE m.group_id=eligible_group.id
    AND m.status='active'
    AND eligible_group.eligible
    AND ($2::uuid IS NULL OR m.user_id>$2::uuid)
  ORDER BY m.user_id
  LIMIT $3::int
) page ON true
ORDER BY page.user_id NULLS LAST
```

`$1`, `$2` and `$3` are values sent separately from the SQL text: group ID,
cursor ID and `pageSize + 1`. UUID ordering is PostgreSQL's stable byte order.
The extra row tells Groups whether another page exists; it is not included in
the current response. Comparing `user_id` to the prior cursor avoids offset
pagination, where inserts or removals can shift page positions. `status='active'`
excludes memberships that have left or been removed.

Each later call supplies the token from the previous response. The service
validates its encoding, version, both UUIDs and the group binding before using
the cursor. Bad arguments/tokens return `INVALID_ARGUMENT`; an unknown group
returns `NOT_FOUND`; a database problem returns `UNAVAILABLE` with a safe,
fixed message. Disabled or below-minimum groups deliberately return an empty
page, so the consuming worker can finish that notification with no recipients.

## Setup and verification

Configure the Groups workload TLS directory as before. Set
`GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS` to the comma-separated
fingerprints authorized to list recipients, and
`GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS` to the separate set authorized
to check one member. Both RPC methods reject clients without mTLS certificates,
including in local mode. Use disposable workload certificates for local
testing. Provision and rotate these values as deployment configuration; do
not commit real fingerprints.

The standalone local TLS test uses the same certificate helper to make a
temporary CA and distinct Events, Location, Notifications and untrusted client
certificates. It starts the real mTLS server and verifies malformed and empty
allowlists, same-CA denials, method-specific authorization, and a replacement
certificate after a rotation. The test substitutes synthetic query results,
so the transport check does not need PostgreSQL:

```powershell
pnpm exec vitest run tests/groups-membership-mtls.test.ts
```

These are disposable one-day certificates written under a temporary OS folder
and deleted by the test. They are not deployment credentials and do not test
production certificate provisioning.

The PostgreSQL regression checks are in
[`integration.test.ts`](../../services/groups/src/integration.test.ts). They
exercise active/left/removed memberships, keyset paging, forming and disabled
groups, invalid inputs, database errors, and trusted/untrusted/no-certificate
callers. Run them with a disposable `GROUPS_TEST_URL`:

```sh
pnpm exec vitest run services/groups/src/integration.test.ts
```

With an isolated disposable database, the Groups and Location integration
tests passed (2/2). Each test creates and removes a temporary schema; local
TLS tests create short-lived certificates and remove them afterward. Without
`GROUPS_TEST_URL`, the database-backed Groups case is skipped.

The local member-list transport and fail-closed fanout tests were also run
together with
[`notifications-arrival.test.ts`](../../tests/notifications-arrival.test.ts):
8 tests passed. The fanout cases use synthetic adapters; they do not prove a
production Notifications consumer or Identity account-status integration.

The integration test needs PostgreSQL, the repo's migrations, OpenSSL for its
short-lived test certificates, and installed workspace dependencies.
