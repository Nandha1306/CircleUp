# 1. Requirements analysis

## Actors and scope

A prospective member registers, a member participates in their groups, a group owner manages memberships, and an admin manages rules, users, groups and reports in the portal. A user can hold different group roles in different groups. The product spans the React web app, React Native mobile app and separate React admin portal.

## Functional requirements and traceability

| ID | User story and acceptance | Use case | Owner and first demonstration |
| --- | --- | --- | --- |
| F-ID | As a member, I can register with age validation, verify email, sign in, refresh and sign out. Expired codes, ineligible registration and revoked credentials fail. Admin login requires a second factor and a scoped role. | UC-01 | Nandha, S1 |
| F-GRP | As an owner, I can create a group, invite by link, phone or email, remove members and transfer ownership. As an invitee, I can accept or decline. As a member, I can leave. Accepting the same invite twice produces one membership. Concurrent joins cannot exceed the limit. | UC-02 | Pavi, S1–S2 |
| F-LOC | As a member, I can share live location for a chosen duration or share a pin and see authorized shares on a map. I can stop at any time. Stop, expiry, revocation and leaving remove the live point from viewers. | UC-03 | Pavi, S2 |
| F-MED | As a member, I can upload a photo, browse a shared group album, view thumbnails and download approved images. Size, quota and access are enforced at upload and delivery. | UC-04 | Mohan, S2 |
| F-EXP | As a member, I can split an expense equally, by fixed amount or by percentage, view balances and suggested simplified payments, record a payment and confirm receipt. Retrying a request never duplicates the ledger entry. | UC-05 | Mohan, S1 and S3 |
| F-CAL | As a member, I can ring my group and join, leave and mute an audio or video call on web and mobile. A removed member loses access and configured participant and duration limits hold. | UC-06 | Nandha, S3 |
| F-EVT | As a member, I can schedule an event with time and place, RSVP yes/no/maybe, receive reminders and start a group call or notify attendees. A reminder fires once per recipient even if a job retries. | UC-07 | Niviya, S3–S4 |
| F-ADM | As an admin, I can update scoped rules without a release, manage users and groups, and resolve reports with an audit trail. Members can submit a report. An admin assigned to one scope cannot inspect or act on another. | UC-08 | Niviya, S1 and S4 |
| F-RT | As a member, I can receive authorized live updates or recover state after reconnecting. As a recipient, I can get invite, call and event notifications. Revoked subscriptions cease delivery. | UC-09 | Pavi and Nandha, S2–S4 |

## Rules catalog

| ID | Rule and enforcement point | Acceptance |
| --- | --- | --- |
| R-01 | Minimum and maximum active membership. Groups checks capacity inside the join transaction. A group below minimum is forming and group features lock until it returns to active. | Two invites compete for the last seat. Exactly one is accepted. Departures are allowed. |
| R-02 | Registration minimum and maximum age, inclusive. Identity computes age from date of birth on the applicable local calendar date. | Test birthdays, leap dates and both boundary ages. |
| R-03 | Group joining minimum and maximum age, inclusive. Groups calls Identity for eligibility against the current effective rule version. | The client cannot override eligibility. DOB stays with Identity. |
| R-04 | Feature switches per scope. Owning services check policy before protected actions. Realtime removes access and services stop affected sessions within the propagation target. | Toggle location off during a share. A new update fails and peers clear the map. |
| R-05 | Maximum bytes per upload and total bytes per group. Media reserves quota transactionally and checks actual bytes and decoded content before processing. | Simultaneous uploads cannot exceed quota. Expired and rejected uploads release reservations. |
| R-06 | Maximum call participants and duration. Calls checks capacity when issuing a reservation, enforces capacity at the SFU and ends expired rooms. | Connect eight users under the default rule, reject a join beyond the configured cap and force-end an expired room. |
| R-07 | Effective rules resolve by organization, then region, then global for each key. Rules owns versions and auditing. Each new protected decision takes the current version, including while UI caches lag. | Test overrides and scoped admins. No deployment is required. Propagate UI and active-session changes within 5 s as a proposed project target. |

Proposed product defaults follow the prior design where possible. First release uses an 18+ cohort, self-declared DOB tied to verified email, INR by default with one currency per group, record-only settlements, no live location history and 24-hour pins. Organization is assigned by an admin and each group inherits its creator's scope at creation. New age/size policy applies to future joins, while current members retain membership. A feature-off action immediately blocks new operations and starts active-session shutdown. Confirm under-18 policy with the product sponsor before accepting school users. Confirm phone invitation delivery, iOS background ringing and device coverage before committing the full release. A telephone invite has a phone-bound identifier and token. SMS delivery is a distinct provider dependency and must be demonstrated if required. Email and link remain usable while integration is pending.

## Nonfunctional requirements

| ID | Required outcome | Evidence and milestone |
| --- | --- | --- |
| N-01 | Invite or join visible to the relevant peers in under 2 s. | Measure from accepted action to peer UI under representative load. Report p50, p95, p99 and share over limit. Pavi, S2/S6. |
| N-02 | Live location is visible on another device with p95 under 3 s. | Device-to-device location test with mixed REST/WSS traffic and reconnects. Pavi, S2/S6. |
| N-03 | Calls connect in under 5 s on typical networks. | Measure from accepting the call to first received remote audio. Publish network profile and p50/p95/p99. Nandha, S3/S6. |
| N-04 | At least 8 participants per call with stable audio. | Web/mobile mix. Proposed stability threshold is audio packet loss under 2% and jitter under 30 ms. Record actual results. Nandha and DevOps, S6. |
| N-05 | Expenses always add up and net debts balance exactly to the smallest currency unit. | Integer invariant tests, retries, concurrent settlement and reconciliation. Mohan, S1/S6. |
| N-06 | A 10 MB image is shared in under 5 s on 4G. | Test a 10 MB source and record preview-visible and fully processed/downloadable times separately. Confirm which defines acceptance. A 10 MB full upload in 5 s needs at least 16 Mbps uplink before overhead. A preview result alone cannot certify full-file delivery. Mohan, S2/S6. |
| N-07 | Server enforces age and group size every time. | Bypass, stale-policy and concurrent writes tested at owning services. Pavi, Nandha and Niviya, S2/S5. |
| N-08 | 5,000 concurrent users and 500 active calls at the same time. | DevOps supplies venue and SFU capacity. The team supplies workload model, script and measured report. Any smaller test is recorded as partial evidence, with the remaining scale gap. S6. |
| N-09 | Threat model and reproducible security test report. | Abuse, cross-scope, direct-access, TLS, signed media access and sensitive-data handling cases. S5/S6. |
| N-10 | Dashboards, runbooks and restore drill. | DevOps owns delivery and measured recovery. Feature owners supply telemetry, replay behavior and domain reconciliation checks. S6. |
| N-11 | Web, mobile and admin deployed and interoperable. | DevOps deploys. Team runs the full two-person demo and records evidence. S6. |

Use mobile permission denial, lost network, no data and service failure in acceptance tests alongside the happy path. The release demo shows web and mobile users creating a group, sharing live location and a photo, splitting an expense, calling, scheduling an event, and seeing an admin rule take effect without a release.
