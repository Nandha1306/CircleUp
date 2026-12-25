# Location next-phase proposals

**Contract and Teacher Tracking status:** proposals only. No shared proto,
event schema, production adapter or Teacher Tracking behavior is changed here.

## APP-US-024: Location to Notifications

**APP-US-024 status: Implemented (local).** Production delivery, trusted
account-status integration and device acceptance remain pending.

### Existing boundary

Location writes a metadata-only `location.arrival` event to its own
`location_event_outbox`; the shared event contains group, share, alert and
arriving-user IDs, never coordinates. The owner-specific publisher can publish
to `location.events`. See [the event type](../../packages/events/contract.ts),
[Location's event write](../../services/location/src/routes.ts) and
[the publisher](../../packages/events/producer-worker.ts).

Notifications currently consumes only `identity.events` and `groups.events`,
and its consumer accepts only OTP and invite events. It has no production
arrival consumer. The local fanout helper requires adapters for current
eligibility, mute state and inbox insertion; it is not wired to a runtime. See
[the Notifications stream](../../services/notifications/src/stream.ts),
[consumer](../../services/notifications/src/consumer.ts) and
[arrival helper](../../services/notifications/src/arrival.ts).

Groups already exposes paginated `ListEligibleGroupMembers` with a
certificate-fingerprint allowlist. Its current mTLS and allowlist behavior is
described in [the Groups RPC lesson](../../learning/groups/09-eligible-member-list-rpc.md).
Identity has `CheckSession`, `CheckTeacher` and `CheckGuardian`, but no private
RPC to ask whether an arbitrary user account is currently active. A session
check cannot replace account status because an arrival event has no session ID.

### Proposed contract for Niviya's approval

1. Keep the existing `location.arrival` version 1 envelope unchanged. The
   consumer validates the shared schema and dispatches only this event type
   from `location.events`.
2. Before inserting any inbox row, ask Location whether the exact event is
   still current. Proposed private mTLS RPC, **not yet added to
   `internal.proto`**:

   ```text
   LocationArrivalStatusService.CheckArrivalEventCurrent
     request:  event_id, group_id, share_id, alert_id, arrived_user_id
     response: current (boolean)
   ```

   Location must match every supplied ID to its stored event and confirm the
   alert was reached, not revoked, the share is not stopped or expired, and
   effective Location policy is enabled. `current=false` is a terminal
   suppression. Invalid identity fields return `INVALID_ARGUMENT`; transport
   or database failure returns `UNAVAILABLE`. The response contains no
   coordinates, labels or recipient list.
3. Use Groups `ListEligibleGroupMembers` as the candidate source. Recheck
   current membership immediately before each insert. Nandha should confirm
   whether the existing `CheckMembership` RPC's trusted-CA mTLS boundary is
   sufficient for that recheck or needs its own workload allowlist; today the
   explicit fingerprint allowlist is enforced on `ListEligibleGroupMembers`.
4. Require a trusted Identity account-status decision for the arriving member
   and each recipient. Nandha owns the method and proto contract. Until it is
   approved and available, production fanout must fail closed; do not infer
   active status from a JWT claim, group membership, or a demo fixture.
5. Recheck Location state, Groups membership and Identity status immediately
   before insertion. Keep the existing mute check in the inbox insert and
   deliver inbox-only copy with no coordinates or destination label.
6. Treat Valkey delivery as at-least-once. A permanent stale/denied result may
   be acknowledged without delivery. An unavailable dependency or failed
   insert must leave the event retryable; the existing unique
   `(event_id,user_id)` key makes already-completed inserts idempotent on retry.

The fanout adapter boundary and exact retry/ack behavior require Niviya's
approval. The Location status RPC requires Niviya's confirmation that this is
the needed consumer contract. Nandha must separately approve account-status
semantics and workload authorization. These checks occur across service
databases, so they cannot form one atomic transaction; the proposed immediate
rechecks minimize, but cannot eliminate, cross-service races.

### Ownership and security checkpoints

| Work | Owner | Current state |
|---|---|---|
| Location outbox producer and proposed current-alert adapter | Pavi | Producer exists; adapter awaits contract approval |
| Location arrival consumer, recipient fanout and inbox delivery | Niviya | Not connected to the production consumer |
| Groups eligible-member RPC, fingerprint allowlist and local TLS tests | Pavi | Implemented; Nandha review of workload authorization/certificate requirements pending |
| Current account-status RPC and Identity implementation | Nandha | Interface does not exist |
| Production certificates and allowlists | Assigned platform owner | Not provisioned; production wiring remains disabled |

### Synthetic acceptance coverage

| Scenario | Existing/local coverage | Limit |
|---|---|---|
| Consent denied; revoked consent; share stop and expiry | [`location.test.ts`](../../tests/location.test.ts) | PostgreSQL integration test; not rerun in this phase |
| Stale, future, missing and inaccurate GPS; 50m/100m boundaries | [`location-arrival.test.ts`](../../tests/location-arrival.test.ts) | Pure synthetic unit tests |
| Concurrent points and one event per share | [`location.test.ts`](../../tests/location.test.ts) | PostgreSQL integration test; not rerun in this phase |
| Membership loss and account suspension | [`notifications-arrival.test.ts`](../../tests/notifications-arrival.test.ts) | Synthetic `isCurrent` adapter; not a live Groups/Identity integration |
| Groups or live-eligibility dependency outage | [`notifications-arrival.test.ts`](../../tests/notifications-arrival.test.ts) | Verifies rejection before inbox insertion; production retry path is not connected |
| Authorized and unauthorized service certificates | [`groups-membership-mtls.test.ts`](../../tests/groups-membership-mtls.test.ts) | Disposable local certs and a fake database; no production certs |
| Full Groups membership/database integration | [`integration.test.ts`](../../services/groups/src/integration.test.ts) | Requires `GROUPS_TEST_URL`, absent in this environment |

Android compilation and physical-device acceptance remain Mohan's work.
Pavi and Mohan will perform device acceptance; Niviya records the end-to-end
result. No production delivery or device pass is claimed by these local tests.

### Verification in this phase

- `pnpm exec vitest run tests/groups-membership-mtls.test.ts tests/notifications-arrival.test.ts` passed 8/8 focused tests.
- `pnpm check` passed lint, both TypeScript checks and contract validation. The full test run reported 675 passed, 260 skipped and one unrelated failure in `tests/expense-events.test.ts`; its isolated rerun passed 1 test with 6 skipped. The full command stopped before build, so `pnpm build` was not run.
- No Groups PostgreSQL integration test ran because `GROUPS_TEST_URL` is unavailable.

## APP-US-023: Teacher Tracking requirements proposal

The repository's Pavi task file names the story but has no detailed acceptance
rules. The local 21 December workbook has no APP-US-023 row. The shared master
sheet currently requires sign-in in the available browser session, so its
tracker criteria could not be inspected. This proposal uses the lead's
instructions and is **not approved for implementation**.

| Area | Proposed rule (approval required) |
|---|---|
| Authorization | The student shares only their own location. A viewer must be an active, Identity-verified teacher and an active member assigned to that specific school group. Recheck authorization on every read and before delivery; group owner/admin status alone grants no location access. Fail closed on suspension, membership loss or dependency failure. |
| Consent | The student starts each session and explicitly agrees after seeing the named group, teacher audience, live-location purpose and expiry. A teacher cannot start, renew or silently enable collection for a student. Declining must not affect attendance, grades or access to school features. For a minor, require verified guardian consent and the student's assent; an adult student consents for themselves. |
| Audience | Show location only to the teacher or teachers explicitly assigned to that class and named before consent. Exclude classmates, unrelated teachers, other groups and general administrators. Do not include guardians as viewers unless that audience is separately approved and disclosed. |
| Visibility and control | Keep a persistent sharer status showing that location is live, the named audience and the expiry time. Provide a one-action Stop/revoke control. Any background collection is a separate opt-in with the operating-system indicator; never enable it automatically. |
| Duration and retention | Proposed maximum: one 60-minute session with no automatic renewal; a new session requires fresh consent. Keep only the latest live position while the share is active, with no route history. Delete it immediately on stop, revocation, eligibility loss or expiry. Retain consent/audit metadata without coordinates for at most 30 days, then delete it. |
| Acceptance | Verify consent denial and OS permission denial create no share; only assigned active teachers can read; group removal, teacher-role removal, account suspension, revocation and expiry stop access; outages fail closed; status and stop controls are visible; no coordinates appear in logs, notifications or durable history. Perform real-device acceptance with Mohan; Niviya records the end-to-end result. |

The 60-minute limit and 30-day metadata retention are conservative starting
proposals, not approved product decisions. Before implementation, the lead and
Nandha should approve the minor-consent rule, exact class/teacher assignment
source, audience, session duration, metadata retention and outage behavior.
No Teacher Tracking implementation is included in this branch.
