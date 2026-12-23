# 10 · NA-A02 implementation stages and current status

[Previous: Verification and limitations](09-verification-and-handoff.md) · [Course index](README.md) · [Next: NA-A03 implementation plan](11-outbox-and-deduplication-plan.md)

**Study goal:** Review completed stages and remaining team decisions. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


The task is Sessions and join eligibility: JWT verification, refresh rotation and CheckJoinEligibility, keeping DOB private. Core local implementation is now written and verified. Production rollout and team acceptance are separate. The original four-hour estimate is planning data, not measured effort.

## What changed from NA-A01

| Stage | Implemented result | Study next |
| --- | --- | --- |
| Contract/configuration | Explicit web/mobile header, exact web Origin, signing labels/key files and separate Groups TLS identity | OpenAPI, config.example.env, lesson 07 |
| Token/session persistence | jose ES256 provider, migration 002, transaction-aware initial issuance and active-session verification | Lesson 07: types, tokens, repository, service |
| Refresh replay | One-use rotation, retained used digests, family lock and committed revocation on replay | Lesson 07: refresh and transaction |
| HTTP transport | Refresh/logout, secure scoped web cookies, mobile JSON, request protection and no-store | Lesson 07: transport |
| Private eligibility | Shared proto, authorized mTLS caller, private DOB lookup, requested policy zone/version | Lesson 08 |
| Verification/operations | Disposable PostgreSQL, HTTPS and actual Groups-client mTLS tests, CI suite update, Docker proto packaging and setup helper | Lesson 09 and service README |

## Read in this order

1. [Session walkthrough](07-sessions-and-tokens.md): follow account → family → generation, then read every function beside its actual code.
2. [Eligibility walkthrough](08-join-eligibility.md): follow Groups request → TLS authorization → policy date → private lookup → boolean response.
3. [Verification and handoff](09-verification-and-handoff.md): distinguish executed evidence from pending integration.

The files under sessions are types.ts, tokens.ts, configuration.ts, repository.ts, service.ts and transport.ts. Eligibility has service.ts, repository.ts and server.ts. bootstrap.ts composes these providers; routes.ts uses expanded http-schemas.ts; migration 002 adds session tables and the migration runner applies versions once. Existing registration-age calculations are reused. Code comments and spaced blocks explain each function and non-obvious transaction step.

## Important current decisions

Access JWTs last 15 minutes by default. One login family lasts an absolute 30 days. Refresh rotation never extends that deadline. Browser refresh is HttpOnly; mobile receives refresh JSON for client secure storage. Web JSON still includes accessToken for the existing contract, but clients should keep it in memory. Strict duplicate refresh revokes the family, so clients must serialize refresh calls.

Registration remains UTC. Join eligibility uses Groups' validated IANA policy timezone, which may differ at midnight; do not infer it from country. Groups owns its age bounds/version, and Identity owns DOB. ES256 uses the established jose library; session IDs and synthetic keys are not hardcoded production credentials.

## Remaining integration and acceptance

Real Notifications delivery, admin MFA, frontend OS storage, Groups REST token consumption and production rollout remain pending. NA-A03 now implements the session-revocation outbox, publisher and durable Realtime consumer; see lessons 11–12. Actual socket enforcement belongs to NA-A04. The mTLS test uses actual Groups client code and real Identity/PostgreSQL, but does not prove a deployed invitation UI flow. Confirm contact claims, issuer/audience trust and policy zones with the team. Production key/certificate provisioning and renewal belong with DevOps.

Do not mark a suggested exercise as executed, or a local test as hosted CI. New PRs target release. Learning files remain intentionally local under learning/. See the service README for setup and migration commands.


---

[Previous: Verification and limitations](09-verification-and-handoff.md) · [Course index](README.md) · [Next: NA-A03 implementation plan](11-outbox-and-deduplication-plan.md)
