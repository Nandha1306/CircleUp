# 09 · Verify NA-A01 and understand what remains

[Previous: Private eligibility](08-join-eligibility.md) · [Course index](README.md) · [Next: Implementation checklist](10-implementation-checklist.md)

**Study goal:** Distinguish executed evidence from pending integration. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


This guide records NA-A01 baseline evidence and the subsequent NA-A02 update. Current configured startup uses real local sessions and private eligibility, while delivery remains a fake mailbox. Earlier fixture-only results below are historical NA-A01 evidence; the NA-A02 section describes the current code.

## Final implementation map

```text
services/identity/
├── README.md                         # Setup, commands, limitations and verification
├── VERIFIED_CONTACT.md               # Proposal for Pavi; agreement is pending
├── config.example.env                # Non-secret configuration template
├── migrations/001_identity_registration.sql
└── src/
    ├── server.ts                     # Safe startup and explicit demo wiring
    ├── cli.ts                        # Separate migrate/demo commands
    ├── routes.ts                     # Fastify schemas, Problem mapping and readiness
    ├── registration-age-policy.ts    # Pure calendar age evaluation
    ├── otp-rules.ts                  # One shared OTP algorithm and its contracts
    ├── otp.ts                        # Small memory adapter using shared rules
    ├── otp-delivery.ts               # Delivery interface and guarded fake inbox
    ├── request-email-otp.ts           # Await issuance, then deliver
    └── registration/
        ├── database.ts               # Dedicated, bounded connection pool
        ├── migrate.ts                # Transactional, versioned SQL runner
        ├── types.ts                  # Business and repository interfaces
        ├── errors.ts                 # Safe expected failures
        ├── service.ts                # Signup/OTP orchestration, no SQL
        └── repository.ts             # PostgreSQL mapping and locked transactions

tests/
├── identity-registration-age.test.ts
├── identity-otp.test.ts
├── identity-otp-delivery.test.ts
├── identity-registration-db.test.ts
└── identity-routes.test.ts

learning/services/identity/
├── README.md
├── 00-reading-typescript.md
├── 05-registration-age-policy.md
├── 03-otp-lifecycle.md
├── 04-fake-mailbox-delivery.md
├── 06-durable-registration.md
├── 02-startup-and-http-flow.md
└── 09-verification-and-handoff.md
```

Root package.json adds identity:migrate and identity:demo. The CI workflow adds identity-db to the gate. Identity's Dockerfile installs its workspace dependencies as well as root build tooling; otherwise pg would not resolve during bundling. No unrelated service implementation was changed. The shared service test now expects unconfigured Identity readiness to fail.

## Why CI needs a database job

```yaml
env:
  IDENTITY_DB_TEST: '1'
  IDENTITY_DATABASE_URL: postgres://identity_test:local-test-only@127.0.0.1:5432/circleup_identity
```

These are the job's environment settings, not JavaScript. The opt-in flag enables database tests. The URL points at a temporary PostgreSQL service in the runner. All listed credentials are disposable test values. No production secret is supplied.

```yaml
- name: Verify migrations and atomic registration against PostgreSQL
  run: pnpm exec vitest run tests/identity-registration-db.test.ts
```

The test suite applies the migration twice, verifies real transaction behavior and deletes only its unique records. The service health check waits until PostgreSQL accepts connections. The job checks out the same requested merge ref as the other code jobs; it must test the selected candidate, not a convenient different branch.

```yaml
needs: [pr-format, checks, identity-db, images, gateway-transport]
```

needs makes gate wait for these jobs. Its shell tests require every job's result to be success. A failed database acceptance case must fail the gate even if lint and ordinary unit tests pass. Nothing has been pushed or run on hosted CI during this local implementation; adding a workflow is not evidence that GitHub executed it.

## Actual verification and limits

Local Node 22.14.0 full pnpm check passed: lint, root/mobile types, 60 contract paths, 22 event examples, protobuf checks, 77 ordinary tests and builds. The 13 database tests were skipped by that ordinary run and executed separately against isolated PostgreSQL 16, where all passed. A busy-workstation rerun initially timed out the HTTP/database case at five seconds; the test now has an integration-specific 15-second timeout and passed on rerun.

The Node 24 Identity Docker image built successfully. All 84 Identity-specific cases passed inside the Node 24 build-stage image. All 13 database acceptance cases then passed again against a fresh isolated PostgreSQL 16 container, with migration SQL mounted read-only, proving first-time and repeat migration under Node 24. Hosted CI, deployed email delivery, browser/mobile authentication and staging rollout remain unverified.

## Completion checklist for discussion

| Requirement | Status |
| --- | --- |
| Request/verify email OTP contract with fake delivery | Implemented and locally tested |
| Expired code rejected | Proven in memory and real PostgreSQL tests |
| Invalid age rejected without account creation | Proven in PostgreSQL tests |
| Global registration-age defaults and UTC date | Implemented as development policy |
| Verified-contact fields prepared | Implemented internal shape and proposal; agreement with Pavi pending |
| Peer review and production cohort/leap-day approval | Pending; do not claim Done on their behalf |
| Real sessions/cookies/refresh | Implemented locally in NA-A02; see the current evidence below |
| Durable event outbox and Realtime receipts | Implemented locally in NA-A03; see current evidence below |
| Real Notifications email handoff | Pending; OTP delivery still uses the fake mailbox |

Code completion for the local fixture scope does not equal production readiness or team acceptance. Keep the tracker In review or In progress until the named remaining acceptance actions are resolved. No automatic tracker update or message to another teammate has been performed.

## Explain this independently

### Use the source comments as a reading map

Each Identity function/method now has a purpose comment above its declaration, including constructors and private helpers. Constructors explain setup; public methods explain what they accept/do/return; helpers explain validation or shared mechanics. Fastify handlers and startup callbacks have comments describing their role in the flow. Comments near transaction attempts, UTC selection and code replacement explain why the order matters.

For example, read this comment together with the signature in registration/service.ts:

```ts
/** Keep verification, signup and consumption atomic while preserving failed-attempt commits. */
async verify(email: string, code: string, profile: RegistrationProfile | undefined, session: SessionFactory): Promise<SessionResponse> {
  // Continue through the actual body in service.ts and lesson 06.
}
```

This is a signature illustration, not a complete replacement method. The comment describes the intended work. The parameters tell you its inputs, and Promise<SessionResponse> tells you to await the result. The comments inside explain the important decisions; lesson 06 explains the actual blocks in more detail. Comments are guidance, while executed tests provide behavioral evidence. This comment-only update does not add a new feature or change the flow.

## Structural cleanup in the same feature PR

### Learning review after cleanup

The learning indexes now describe the connected implementation rather than saying routes are still planned. Lesson 00 expands callbacks, generics, narrowing and object syntax. Lesson 06 covers helper behavior, the connection pool, migration execution and repository methods. Lesson 02 walks through startup and concrete success/failure paths, including existing accounts and concurrent verification. Use the source map in the Identity README to choose the matching lesson.

This learning-only update changes no application code. Documentation links, code fences and selected added source excerpts were checked; application tests were not rerun for prose changes. The implementation test evidence below belongs to the preceding code cleanup. Study exercises are suggestions, not additional tests already executed.

OTP generation, protection, cooldown, expiry and attempts now live in one OtpRules implementation. The memory adapter saves prepared records in a Map; RegistrationService persists their changes through a transaction interface. PostgreSQL SQL and row mapping live in repository.ts; routes depend on RegistrationOperations from types.ts. The old combined store.ts is removed. The database schema, API responses and fake session boundary were unchanged by that historical cleanup. NA-A02 subsequently adds migration 002 and signing/TLS configuration.

Lessons 02 and 04 were updated in place to explain the actual new code; lessons 00, 03 and 05 and this file map were kept synchronized. The refactor passed all 84 Identity-specific Node 24 cases against disposable PostgreSQL, including the 13 transaction tests. Full-workspace `pnpm check` also passed: lint, type checks, contract/event validation, ordinary tests and builds. Documentation links and code fences were checked. Hosted CI is separate and must be reviewed after the push. The learning folder remains local under the existing ignore rule.

Start with an OTP request and trace the route, coordinator, database transaction and fake mailbox. Then trace verification: lock email, validate challenge, read global policy, compute UTC date, insert eligible account, create session response, consume code and commit. Explain why a failed attempt must commit, while invalid signup or session-boundary failure must roll back. Finally identify which configuration is still a development assumption and what must change before another service can trust a real token.

Exercise: predict what happens when two replicas verify the same code simultaneously, and name the test that proves your answer. Then explain why restarting with a different hashing secret breaks outstanding codes without deleting them.

## NA-A02 current verification and handoff

The later learning-only reorganization places the files in numeric study order (00–10), with a flow/change map and Previous/Next navigation. Startup excerpts now explain cli.ts, database.ts, bootstrap.ts and server.ts in execution order. Eleven sequential lessons and 48 selected current-source excerpts were checked, and documentation links/code fences passed. No application behavior changed and application tests were not rerun for this documentation-only edit; the implementation evidence below is from the preceding NA-A02 work.

The local implementation now signs/verifies member JWTs, persists initial sessions atomically with signup, rotates refresh credentials, commits replay-family revocation, supports refresh/logout HTTP transport and serves private CheckJoinEligibility. The actual merged Groups client was tested against the Identity service over mTLS; another CA-trusted workload was denied. Real HTTPS cookie refresh/logout passed. The standalone bootstrap smoke loaded the generated persistent local signing files, checked the migrated database and bound port 9101, then closed cleanly.

Final consolidated verification on Node 24.24.0: all 116 Identity cases passed, including 13 registration and 10 session PostgreSQL cases. Full pnpm check passed with 108 ordinary tests and 24 opt-in cases skipped, plus lint, root/mobile type checks, 60 contract paths, 22 event examples and server/web/admin builds. The skipped database suites have the separate focused evidence above. One overloaded simultaneous build/check attempt hit 5-second startup timeouts; the final standalone full check passed without changing timeout settings. The final Node 24 Docker image built successfully; proto packaging was verified. Documentation links and fences were checked. Hosted CI has not run for this unpushed branch.

Migration 002 was applied only to a disposable test database. Generated local setup keys/certificates are ignored; the existing root env file was not read or changed. Signing/TLS production provisioning, real delivery, frontend integration, admin MFA, cross-service revocation/events, retention cleanup and explicit team acceptance remain follow-ups. Registration still uses UTC; join eligibility uses the requested validated IANA zone. Learning guides explain actual code in lessons 08 and 09 and remain local/ignored.


---

[Previous: Private eligibility](08-join-eligibility.md) · [Course index](README.md) · [Next: Implementation checklist](10-implementation-checklist.md)

## NA-A03 current evidence

Node 24 verification passed: 11 event cases on real disposable PostgreSQL 16/Valkey 8.1; the earlier focused run also passed all 23 existing Identity PostgreSQL cases. Actual child processes exited at publish-before-mark, before consumer COMMIT and after COMMIT-before-ACK, and restart recovered delivery without repeating a committed effect. Full pnpm check passed with 111 ordinary tests and 34 intentional opt-in skips plus lint, types, contracts and builds. Both service images built, their bundled migration commands passed against disposable databases, and both image workers logged healthy then stopped on SIGTERM with exit code 0. Hosted CI/deployment remain unverified. The developer account database was untouched. See [the implemented design](11-outbox-and-deduplication-plan.md) for limitations.
