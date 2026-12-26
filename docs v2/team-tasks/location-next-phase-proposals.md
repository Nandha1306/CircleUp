# Location next-phase proposals

**Status:** The Location-to-Notifications RPC contract is approved and
implemented locally. The APP-US-023 Teacher Tracking rules below remain a
proposal only. The existing event schema was not duplicated or changed.

## APP-US-024: Location to Notifications

**APP-US-024 status: Partially implemented.** Location can validate a durable
arrival event locally. Production Notifications delivery, trusted account-status
integration and physical-device acceptance remain pending.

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

### Approved RPC contract and implementation

1. Keep the existing `location.arrival` version 1 envelope unchanged. It already
     carries only event, group, share, alert and arriving-user identifiers. No
     coordinates or destination label are added.
2. Before inserting any inbox row, Notifications can ask Location whether the
     exact event remains valid. The approved private mTLS RPC is in
     `internal.proto`:

   ```text
     service LocationArrivalService {
       rpc CheckArrivalEventCurrent(
         CheckArrivalEventCurrentRequest
       ) returns (ArrivalEventCurrent);
     }

     request:  event_id, group_id, share_id, alert_id, arriving_user_id
     response: current (boolean)
   ```

     `arriving_user_id` maps to the existing event field `data.arrivedUserId`.
     Location matches every request identifier against both its durable outbox
     event and alert/share rows. It returns `current=false` for a mismatched,
     unreached, revoked, stopped, expired or policy-disabled event. Invalid UUIDs
     return `INVALID_ARGUMENT`; database failure returns `UNAVAILABLE`. The
     response contains only `current`.
3. The Location RPC requires mTLS and the method-specific
     `LOCATION_ARRIVAL_CHECK_CURRENT_CLIENT_FINGERPRINTS` allowlist. Groups now
     has separate method allowlists:
     `GROUPS_MEMBERSHIP_MEMBER_LIST_CLIENT_FINGERPRINTS` for candidate pages and
     `GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS` for current membership checks.
     An empty list denies access; an unlisted certificate signed by the same CA
     is denied. Rotation can overlap old and replacement fingerprints.
4. Use Groups `ListEligibleGroupMembers` as the candidate source and recheck
     current membership immediately before each insert. Separately verify current
     Identity account status for the arriving member and each recipient. Nandha
     owns `CheckAccountStatus(user_id) -> active` and the Identity implementation;
     that interface is not yet available. Do not infer active status from a JWT,
     group membership or demo fixture.
5. Niviya owns the consumer and inbox delivery. The approved requirements are
     to recheck Location validity, arriving-member eligibility, recipient
     membership and account status immediately before each insert; exclude the
     arriving member; apply preferences in the insert; deduplicate by
     `(event_id,user_id)`; suppress terminally invalid events; and leave outages
     or failed inserts retryable.

These checks run against separate service databases and cannot make revocation
and inbox insertion atomic. Immediate per-recipient rechecks reduce but cannot
eliminate that race. Production delivery remains disabled until Niviya's
consumer, Nandha's trusted account-status interface, workload certificate
provisioning and end-to-end acceptance are complete.

### Ownership and security checkpoints

| Work | Owner | Current state |
|---|---|---|
| Location outbox producer and current-alert RPC | Pavi | Durable producer exists; approved RPC is implemented locally |
| Location arrival consumer, recipient fanout and inbox delivery | Niviya | Not connected to the production consumer |
| Groups eligible-member RPC, method allowlists and local TLS tests | Pavi | Implemented locally; production fingerprints still require provisioning |
| `CheckAccountStatus` and Identity implementation | Nandha | Interface and implementation are not yet available |
| Production certificates and allowlists | Assigned platform owner | Not provisioned; production wiring remains disabled |

### Synthetic acceptance coverage

| Scenario | Existing/local coverage | Limit |
|---|---|---|
| Consent denied; revoked consent; share stop and expiry | [`location.test.ts`](../../tests/location.test.ts) | PostgreSQL integration test |
| Stale, future, missing and inaccurate GPS; 50m/100m boundaries | [`location-arrival.test.ts`](../../tests/location-arrival.test.ts) | Pure synthetic unit tests |
| Concurrent points and one event per share | [`location.test.ts`](../../tests/location.test.ts) | PostgreSQL integration test; not rerun in this phase |
| Membership loss and account suspension | [`notifications-arrival.test.ts`](../../tests/notifications-arrival.test.ts) | Synthetic adapter coverage; no live Identity account-status RPC |
| Groups or live-eligibility dependency outage | [`notifications-arrival.test.ts`](../../tests/notifications-arrival.test.ts) | Fails before inbox insertion; production retry path is not connected |
| Authorized/unauthorized workload, method separation and certificate rotation | [`groups-membership-mtls.test.ts`](../../tests/groups-membership-mtls.test.ts), [`location-arrival-rpc.test.ts`](../../tests/location-arrival-rpc.test.ts) | Disposable local certificates; no production certs |
| Stored-event identifier matching, revocation, expiry and policy checks | [`location.test.ts`](../../tests/location.test.ts) | PostgreSQL-backed integration |
| Groups membership/database integration | [`integration.test.ts`](../../services/groups/src/integration.test.ts) | PostgreSQL-backed integration |

Android compilation and physical-device acceptance remain Mohan's work.
Pavi and Mohan will perform device acceptance; Niviya records the end-to-end
result. No production delivery or device pass is claimed by these local tests.

### Local verification

- `pnpm contracts` validated 102 paths and 29 event examples; RPC types resolved.
- The focused arrival, RPC authorization, Groups mTLS and TLS regression run passed 27/27 tests across six files.
- `services/groups/src/integration.test.ts` and `tests/location.test.ts` passed 2/2 against a unique disposable PostgreSQL Compose project. The project, network and volumes were removed after the run.
- Production certificate provisioning, Notifications consumer integration, trusted Identity status, end-to-end inbox delivery, and Android/device acceptance remain pending.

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

### Teacher Tracking decision register — 26 December

**APP-US-023 remains BLOCKED.** This register consolidates unresolved questions;
it does not approve the preceding proposals or authorize production code. The
existing teacher-class dashboard and global `CheckTeacher` flag are not an
approval to track students or proof of assignment to a specific class.

| Decision | Outstanding question / required approval record | Approval needed from |
|---|---|---|
| TT-01 Purpose and minor consent | Approve the allowed purpose, applicable age/jurisdiction rules, guardian verification/withdrawal and student assent. Define behavior when consent is declined; no adverse academic consequence may be inferred as approved | Lead/governance with Nandha for Identity feasibility |
| TT-02 Audience and assignment source | Name the authoritative class/student/teacher assignment source and which teachers can view each student. Decide whether guardians have any viewer role; group owner/admin or global teacher status alone is insufficient | Lead/governance; Nandha and Pavi review the contract |
| TT-03 Live eligibility contract | Agree trusted interfaces for active account, teacher role, class assignment, membership and guardian linkage, including authorization, error semantics and recheck cadence. Existing RPC names must not be mistaken for missing capabilities | Nandha (Identity), Pavi (Groups/Location), lead approval |
| TT-04 Session and background limits | Approve duration, renewal, expiry, stop behavior and any separately consented background mode. The proposed 60-minute maximum is not an approved value | Lead/governance; Mohan reviews native feasibility |
| TT-05 Retention and audit | Approve latest-point lifetime, immediate removal conditions, coordinate-free audit fields, retention/deletion policy and access to audit records. The proposed 30-day metadata limit is not approved | Lead/governance; Pavi reviews storage impact |
| TT-06 Failure and revocation behavior | Agree fail-closed behavior for outages, suspension, assignment/role removal and consent withdrawal; define bounded stale access and recovery. Cross-service checks cannot make revocation and insertion atomic | Lead/governance; Nandha/Pavi/Niviya review boundaries |
| TT-07 Shared contract and events | Approve any API/RPC/event/schema changes, privacy-safe payloads, workload identities and consumers before coding. Do not silently reuse Arrival Alerts' event as a teacher-tracking channel | Lead; affected service owners review the exact versioned contract |
| TT-08 Acceptance and sign-off | Approve a matrix for unauthorized audiences, minor/adult consent, withdrawal, expiry, outages and physical devices. Identify the sign-off authority; a draft PR or unrelated teacher feature merge is not governance approval | Lead/governance; Mohan/Pavi test, Niviya records shared acceptance |

All eight decisions are **OPEN / no approval evidence recorded** in the inspected
release `7bac1bcf3f4bd63a0868e0c893dbf076081c17d9`. To close a row, record the
approver, date, exact decision and contract version, plus a link to explicit
approval. Requested reviewers above are not claims that they have agreed.
Pavi can maintain this register now; implementation waits for those decisions.
No endpoint, migration, event, location collection or production access is added.
