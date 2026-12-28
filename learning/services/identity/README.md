# Identity: NA-A01, NA-A02 and NA-A03 learning course

Read files in numeric order. Keep the corresponding source beside each guide. Each lesson connects actual code with the reason for the decisions; do not read the implementation checklist as a substitute for the walkthroughs.

Start with [01 — the complete flow and changes](01-flow-and-changes.md) for the big picture, or [00 — TypeScript basics](00-reading-typescript.md) if the syntax is new. Then follow the sequence below. Previous/Next links are at both ends of every lesson.

## Ordered reading path

| Order | Lesson | What you should be able to explain |
| --- | --- | --- |
| 00 | [TypeScript and framework basics](00-reading-typescript.md) | Recognize syntax before following business rules. |
| 01 | [Whole flow and changes](01-flow-and-changes.md) | Connect NA-A01 to NA-A02 before studying details. |
| 02 | [Startup and HTTP](02-startup-and-http-flow.md) | Trace command → providers → route → response. |
| 03 | [OTP lifecycle](03-otp-lifecycle.md) | Explain generation, cooldown, attempts, expiry and consumption. |
| 04 | [Delivery](04-fake-mailbox-delivery.md) | Distinguish protected storage, plaintext message and HTTP reply. |
| 05 | [Registration age](05-registration-age-policy.md) | Explain calendar dates, inclusive bounds and the UTC decision. |
| 06 | [Durable registration](06-durable-registration.md) | Trace SQL locking, signup and the shared session transaction. |
| 07 | [Sessions and tokens](07-sessions-and-tokens.md) | Explain signing/verification, rotation, replay, logout and cookies. |
| 08 | [Private eligibility](08-join-eligibility.md) | Explain IANA dates, private DOB and the authorized RPC caller. |
| 09 | [Verification and limitations](09-verification-and-handoff.md) | Distinguish executed evidence from pending integration. |
| 10 | [Implementation checklist](10-implementation-checklist.md) | Review completed stages and remaining team decisions. |
| 11 | [NA-A03 design and implementation status](11-outbox-and-deduplication-plan.md) | Explain stable IDs, transactions, receipts and recovery boundaries. |
| 12 | [NA-A03 producer code and logic](12-outbox-code-and-logic.md) | Trace actual revocation SQL, leases, publication and retries; continue to the linked shared/Realtime guides. |
| 13 | [Scoped policy and history](13-scoped-policy.md) | Follow policy resolution, version checks and restoration. |
| 14 | [Teens and parent approval](14-teens-and-parents.md) | Explain the waiting login, consent records and the withdrawal race. |
| 15 | [Parent-linking screens](15-parent-linking-screens.md) | Trace waiting credentials, parent-link API transport and consent-first UI. |
| 16 | [Teacher accounts](16-teacher-accounts.md) | Trace global admin authorization, safe repeat grants/removals and the profile `teacher` flag. |
| 17 | [User access and suspension](17-admin-users.md) | Trace a scoped list, a suspension and a safe retry. |
| 18 | [Private parent list](18-private-parent-list-rpc.md) | Explain how Expenses reads only current linked parents. |
| 19 | [The "you are now 18" notice](19-turning-18.md) | Explain the baseline, the one-time record and why two workers write one event. |

## What the course covers
Continue after lesson 12 to [A06: MFA elevation, live-session RPC and scoped policy integration](../realtime/11-live-revocation-and-tls.md). Its Previous link returns to the preceding shared integration lesson.


NA-A01: shared OTP rules, fake mailbox, profile/age validation, PostgreSQL registration and HTTP behavior. NA-A02: real local signed access tokens, durable refresh families, replay revocation, logout, web/mobile transport and private join eligibility. Lesson 01 compares before/after behavior and explains where the transaction connects the tasks.

NA-A03 adds atomic revocation events, an independent publisher and a duplicate-safe Realtime projection. Registration remains UTC; join eligibility uses the requested IANA policy zone. Email delivery remains fake. Production rollout, client integration, socket enforcement and explicit team agreements remain separate work. Historical fixture examples in tests are labeled; configured demo startup uses the session provider.

## How explanations are arranged

1. Purpose and an example input.
2. Actual source excerpt beside its syntax explanation.
3. Business rule, why that order is used and what data changes.
4. Concrete success/failure trace and relevant test.
5. Modification exercise and explain-back checkpoint.

Explanations focus on every meaningful function/block and unfamiliar line; braces and repeated imports are not each given duplicate prose. Repeated syntax links to lesson 00. Explain what a line does and why it exists; do not memorize it.

## Source map: which file should I open?

| Question | Source | Lesson |
| --- | --- | --- |
| What runs when I type a command? | [cli.ts](../../../services/identity/src/cli.ts) | 02 |
| Who creates the objects and starts listening? | [server.ts](../../../services/identity/src/server.ts) | 02 |
| Who checks HTTP JSON and sends responses? | [routes.ts](../../../services/identity/src/routes.ts) | 02 |
| Who connects issuance to delivery? | [request-email-otp.ts](../../../services/identity/src/request-email-otp.ts) | 04, 02 |
| Who captures the local message? | [otp-delivery.ts](../../../services/identity/src/otp-delivery.ts) | 04 |
| Where are shared OTP decisions? | [otp-rules.ts](../../../services/identity/src/otp-rules.ts) | 03 |
| Why is otp.ts still here? | [otp.ts](../../../services/identity/src/otp.ts): memory adapter, not the demo database | 03 |
| Who coordinates signup and consumption? | [service.ts](../../../services/identity/src/registration/service.ts) | 06 |
| Where are SQL and transaction locks? | [repository.ts](../../../services/identity/src/registration/repository.ts) | 06 |
| What shapes do these objects accept? | [types.ts](../../../services/identity/src/registration/types.ts) | 00, 06 |
| Where are age calculations? | [registration-age-policy.ts](../../../services/identity/src/registration-age-policy.ts) | 05 |
| How do login, refresh and logout work? | [sessions/service.ts](../../../services/identity/src/sessions/service.ts) | 07 |
| How are access JWTs verified? | [sessions/tokens.ts](../../../services/identity/src/sessions/tokens.ts) | 07 |
| Where are cookie/mobile decisions? | [sessions/transport.ts](../../../services/identity/src/sessions/transport.ts) | 07 |
| How does Groups ask about join age? | [eligibility/server.ts](../../../services/identity/src/eligibility/server.ts), [service.ts](../../../services/identity/src/eligibility/service.ts) | 08 |
| Who must wait for a parent, and who approved? | [guardians/rules.ts](../../../services/identity/src/guardians/rules.ts), [guardians/service.ts](../../../services/identity/src/guardians/service.ts) | 14 |
| How does Expenses list current linked parents privately? | [guardians/service.ts](../../../services/identity/src/guardians/service.ts), [eligibility/server.ts](../../../services/identity/src/eligibility/server.ts) | 18 |
| Who tells a member that they are now 18? | [guardians/turning-18.ts](../../../services/identity/src/guardians/turning-18.ts) | 19 |
| How are teacher accounts granted, removed and audited? | [teachers.ts](../../../services/identity/src/teachers.ts), [Teachers.tsx](../../../apps/admin/features/teachers/Teachers.tsx) | 16 |
| How are users listed, suspended and reinstated? | [admin-users.ts](../../../services/identity/src/admin-users.ts), [Users.tsx](../../../apps/admin/features/users/Users.tsx) | 17 |
| How are connections and schema prepared? | [database.ts](../../../services/identity/src/registration/database.ts), [migrate.ts](../../../services/identity/src/registration/migrate.ts) | 06 |

## How to study one block

1. Read the input types and write a concrete example on paper.
2. Follow one branch, recording each returned value and database change.
3. Explain unfamiliar syntax using lesson 00 before continuing.
4. Find the test for that behavior; distinguish a suggested exercise from a test actually run.
5. Close the guide and explain why the steps are in that order.

Use three study passes: first understand the request path, then the individual functions, then the failure and concurrency cases. You do not need to memorize imports or every SQL line to explain the design.

## Completion questions

- Where does request validation happen?
- How are expired and reused codes rejected?
- Why do tests use a fake clock and mailbox?
- Where would you change registration-age policy?
- Which behavior is implemented, and which still uses a fixture?

