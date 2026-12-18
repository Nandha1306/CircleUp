# CircleUp delivery tracker

Initial estimates use relative points. Update status, issue and PR links on each change. Status moves from Ready to In progress, Review and Done. Record any blocker with an owner.

## Nandha · reviewer Pavi

| ID | Sprint | Points | Task | Acceptance | Status | Issue | PR |
|---|---|---:|---|---|---|---|---|
| CI-01 | S1 | 3 | Set up workspace and PR checks | A failing test blocks merge | Ready | | |
| ID-01 | S1 | 5 | Email OTP and age gate | Expired code and invalid age denied | Ready | | |
| ID-02a | S1 | 3 | Sessions and signed test users | Refresh replay revokes the family | Ready | | |
| ID-02b | S2 | 3 | Admin MFA and phone binding | Wrong number cannot redeem | Ready | | |
| NOT-01 | S2 | 5 | Delivery worker and test mailbox | Retry produces one delivery | Ready | | |
| CI-02 | S2 | 3 | Image and contract gates | Record digests for seven APIs and worker | Ready | | |
| CAL-01 | S3 | 5 | Audio and video room grants | Web and mobile exchange audio | Ready | | |
| CAL-02 | S3 | 3 | Call interface and permissions | Mute and leave work on both clients | Ready | | |
| NOT-02 | S4 | 5 | Push and inbox preferences | Muted recipients get no optional push | Ready | | |
| CAL-03 | S4 | 5 | Ringing and room limits | Full and expired rooms deny joining | Ready | | |
| ID-03 | S5 | 3 | Suspension and session audit | Revoked sessions lose access | Ready | | |
| CAL-04 | S5 | 3 | Network test rehearsal | Capture first remote audio timing | Ready | | |
| REL-01 | S6 | 5 | Call capacity and CI evidence | Publish measured load and scan reports | Ready | | |
| REL-02 | S6 | 3 | Release handoff | DevOps receives reviewed candidate digest | Ready | | |

## Pavi · reviewer Mohan

| ID | Sprint | Points | Task | Acceptance | Status | Issue | PR |
|---|---|---:|---|---|---|---|---|
| GRP-01 | S1 | 5 | Create groups and issue invites | Owner can invite through each channel | Ready | | |
| GRP-02a | S1 | 3 | Accept and decline | One membership per accepted invite | Ready | | |
| GRP-03 | S1 | 3 | Membership gRPC | Removed and forming fixtures differ | Ready | | |
| GRP-02b | S2 | 3 | Capacity, transfer and leave | Only one user wins the final seat | Ready | | |
| RT-01 | S2 | 5 | Tickets, subscriptions and replay | Reused ticket fails, reconnect resyncs | Ready | | |
| LOC-01 | S2 | 5 | Share, map, stop and pins | Stop rejects a late update | Ready | | |
| RT-02 | S3 | 3 | Membership revocation | Removed viewer loses the live feed | Ready | | |
| LOC-02 | S3 | 3 | Expiry and network changes | Stale point cannot replace a newer one | Ready | | |
| GRP-04 | S4 | 3 | Scoped group policy | New joins respect changed limits | Ready | | |
| RT-03 | S4 | 3 | Mixed event replay | Repeated event does not duplicate UI | Ready | | |
| LOC-03 | S5 | 5 | Location load rehearsal | Measure device-to-device p95 | Ready | | |
| GRP-05 | S5 | 3 | Concurrent join tests | No oversubscription on retries | Ready | | |
| REL-03 | S6 | 5 | Join and live-state report | Attach N-01 and N-02 measurements | Ready | | |
| REL-04 | S6 | 3 | Recovery walkthrough | Reconcile memberships after restore | Ready | | |

## Mohan · reviewer Niviya

| ID | Sprint | Points | Task | Acceptance | Status | Issue | PR |
|---|---|---:|---|---|---|---|---|
| EXP-01 | S1 | 3 | Minor-unit split engine | 1000 splits into 334, 333, 333 | Ready | | |
| MOB-01 | S1 | 3 | Android shell and login | Valid session opens group list | Ready | | |
| MED-01a | S1 | 3 | Upload and quota prototype | Simultaneous reservations obey cap | Ready | | |
| MED-01b | S2 | 5 | Worker, album and downloads | Only approved variants are readable | Ready | | |
| MOB-02 | S2 | 3 | Background location | Permission withdrawal stops collection | Ready | | |
| MED-02 | S2 | 3 | Storage and image tests | Rejected files release quota | Ready | | |
| EXP-02 | S3 | 5 | Expense routes and balances | Net balance is exactly zero | Ready | | |
| EXP-03 | S3 | 3 | Expense screens | Show all three split modes | Ready | | |
| EXP-04 | S4 | 5 | Simplification and settlements | Duplicate confirmation applies once | Ready | | |
| MOB-03 | S4 | 3 | Cross-platform acceptance | Phone and web show the same balance | Ready | | |
| MED-03 | S5 | 3 | 4G upload timing | Record preview and full-ready times | Ready | | |
| EXP-05 | S5 | 3 | Reconciliation suite | All generated shares sum exactly | Ready | | |
| REL-05 | S6 | 5 | Device and ledger evidence | Publish N-05 and N-06 results | Ready | | |
| REL-06 | S6 | 3 | Restore reconciliation | Verify balances and object availability | Ready | | |

## Niviya · reviewer Nandha

| ID | Sprint | Points | Task | Acceptance | Status | Issue | PR |
|---|---|---:|---|---|---|---|---|
| RUL-01 | S1 | 5 | Seed and resolve global rules | Reject inconsistent age ranges | Ready | | |
| WEB-01 | S1 | 3 | Web and admin shells | Member cannot enter admin controls | Ready | | |
| RUL-03 | S1 | 3 | Policy gRPC fixtures | Consumers pass version tests | Ready | | |
| RUL-02 | S2 | 5 | Rule edit, audit and propagation | Disable location during a live share | Ready | | |
| UAT-01 | S2 | 3 | Web and mobile acceptance | Record all day-20 outcomes | Ready | | |
| WEB-02 | S2 | 3 | Map and offline states | Recover after interrupted connection | Ready | | |
| EVT-01 | S3 | 5 | Schedule events and RSVP | A new vote replaces the previous vote | Ready | | |
| RUL-04 | S3 | 3 | Organization and region overrides | Resolve keys by scope precedence | Ready | | |
| EVT-02 | S4 | 5 | Reminders and announcements | Each occurrence sends once | Ready | | |
| ADM-01 | S4 | 5 | Reports and moderation | Only scoped admins may resolve | Ready | | |
| UAT-02 | S5 | 3 | Rule and moderation review | Attach denial and audit evidence | Ready | | |
| UAT-03 | S5 | 3 | Cross-device rehearsal | Record missed steps and defects | Ready | | |
| REL-07 | S6 | 5 | Acceptance sign-off | Each requirement has result and owner | Ready | | |
| REL-08 | S6 | 3 | Demo coordination | Two participants finish the full journey | Ready | | |
