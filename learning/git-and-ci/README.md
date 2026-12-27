# Git and CI lessons

1. [Browser test runner selection](01-browser-runner.md)
2. [Worktree reconciliation and safe release checkout](02-worktree-reconciliation.md)


## Earlier implementation walkthroughs

The following notes describe their original increments; current execution evidence is in the verification and task guides.

Read the [PR format guide](../../.github/PR_GUIDE.md), [workflow](../../.github/workflows/ci.yml) and [release/recovery guide](../../.github/RELEASE.md).

## Everyday flow

Update release, create a story branch, implement a small change, run checks, push, open a PR targeting release, receive independent review, fix feedback and merge after evidence is accepted. A new branch isolates your work; a commit records a snapshot; a PR requests review before integration.

The PR metadata validator accepts current tracker IDs such as `CU-050` in
addition to legacy workbook and Stage A IDs. In
`scripts/ci/pr-metadata.mjs`, `CU-\d{3}\b` means the CU prefix, exactly three
digits, and a word boundary. This accepts `CU-050` and rejects `CU-50`,
`CU-0500` and `CU-050suffix`. It validates the ID's format, not completion.
Run `node --test scripts/ci/pr-metadata.cases.mjs` to check both current and
legacy IDs, reviewer handles, required sections and review checkboxes.

## NA-A02: why the database job matters

The identity-db job now runs both maintained acceptance suites:

```yaml
- name: Verify registration, sessions, HTTPS cookies and private eligibility
  run: pnpm exec vitest run tests/identity-registration-db.test.ts tests/identity-sessions-db.test.ts
```

The job supplies IDENTITY_DB_TEST=1 and a disposable PostgreSQL database. Without the flag, these cases are intentionally skipped, so an ordinary green pnpm check is not evidence that rotation/replay or registration transactions passed. The session suite generates temporary TLS certificates with OpenSSL and checks actual HTTPS cookies and Groups-to-Identity mTLS. Its certificates are test fixtures, not deployment credentials. The final gate already depends on identity-db; adding the second suite makes these failures block that gate too. This workflow change is locally verified; hosted results require a push/PR run.

Code readability is now an explicit project rule: expand nested objects and long signatures, leave space between logical steps and retain purpose comments. This changes how code is arranged, not its business rules. Learning excerpts should be updated whenever the matching source changes.

Future lessons should explain the actual workflow jobs, scripts, permissions, event triggers, merge-ref testing and how to diagnose a failed gate. Passing CI does not prove every acceptance criterion: inspect which tests ran and which were skipped.

## Exercise

Open the workflow and find the final gate. Explain what happens if an image build fails even when the application tests pass.


## NA-A03: real event-delivery acceptance

The required event-delivery job starts PostgreSQL 16 and Valkey 8.1, creates a separate circleup_realtime database and enables EVENTS_TEST=1. It runs the contract and delivery suites with at most two workers. The final gate depends on this job and checks its success explicitly, so skipped ordinary opt-in cases cannot substitute for delivery evidence. Local fixtures may explicitly use plaintext loopback; deployed workers require TLS certificate validation. Public fixture credentials in CI are not deployment secrets.

The integration suite starts actual child processes, terminates them at database/ACK boundaries and restarts delivery with the same event UUID. An existing unique receipt proves the transactional effect already committed. Read [the shared guide](../shared/01-durable-events.md) and [producer walkthrough](../services/identity/12-outbox-code-and-logic.md) to follow the implementation. Workflow YAML and gate configuration are checked locally; hosted execution still requires a push/PR run.

## Database tests that `pnpm check` skips

Many database tests start with `describe.skipIf(...)`. If their environment
variable is missing, Vitest reports them as skipped and the job stays green. A
green `pnpm check` therefore says nothing about them; a workflow step must set the
variable and name the file.

| Job in [ci.yml](../../.github/workflows/ci.yml) | Step | Test files |
| --- | --- | --- |
| `checks` | Media PostgreSQL acceptance | `media-folder-client-db` |
| `identity-db` | Admin user management | `admin-users-db` |
| `event-delivery` | Poll voting, closing and live feed | `polls`, `polls-feed-integration` |
| `event-delivery` | Announcement and closed-poll inbox | `announcement-inbox`, `poll-inbox-db` |
| `event-delivery` | Account deletion across services | `account-deletion-db` |
| `event-delivery` | Member export across services | `member-export-db` |
| `event-delivery` | Admin circle management | `admin-groups-db` |
| `event-delivery` | Arrival inbox insert rules | `arrival-inbox-readiness` |
| `event-delivery` | Arrival validity check over mTLS | `location-arrival-validity-readiness` |

The `event-delivery` steps above each create their own database, so rows from one
cannot change another. `admin-users-db` reuses `circleup_identity` and
`media-folder-client-db` reuses `circleup_media`; each runs after the other tests
in its job that use that database.

When you add a test with `skipIf`, add its step in the same change. Then open the
step's log and check that it says **passed**, not **skipped**.

## NA-A04 ticket/socket acceptance

The required event-delivery job now also supplies REALTIME_TEST=1, REALTIME_LOCAL_FIXTURE=1 and a separate disposable ticket-store database index. It executes both realtime suites after event delivery acceptance. The tests use real Valkey, PostgreSQL, HTTP/WebSocket connections and a local gRPC membership fixture; this proves ticket reuse and outsider subscription denial, not deployed Groups TLS. Ordinary checks intentionally skip this suite without the flag. The Realtime Docker image includes the shared private proto because its RPC adapter loads it at runtime. Temporary files/checkouts are excluded from the image inputs. See [the socket lesson](../services/realtime/04-socket-and-membership-code-and-logic.md) for the actual code and lifecycle.

## A05 replay/client acceptance

The required event-delivery job now creates a disposable Groups database and explicitly enables REPLAY_TEST. It runs replay storage, client and real socket/provider suites after A04 acceptance. The decisive reconnect test expires a real Valkey history key, obtains a new ticket and proves snapshot recovery reaches live again. Separate fixtures run browser/native adapters against actual Groups RPC code on two app instances. Snapshot values and producer envelopes remain fixtures; CI green does not certify production producer dispatch or completed application screens. See [the A05 status guide](../services/realtime/05-replay-and-client-plan.md).
