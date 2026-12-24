# A06 completion evidence

[Guide: live revocation, admin MFA and TLS](../services/realtime/11-live-revocation-and-tls.md)

## Implemented behavior

- Realtime periodically checks every authenticated socket, including idle/legacy sockets, retains authorization error codes and rechecks authorization after replay I/O.
- Identity supplies a private workload-authorized mTLS session-status RPC. Groups/Location verify live session/account binding after public-token verification and deny logout immediately on subsequent requests.
- Operator-provisioned TOTP MFA issues separate five-minute admin credentials. Durable account attempt limits and atomic counter consumption reject brute-force attempts, replay and concurrent duplicate elevation. Member/admin credential purposes and audiences are separate.
- Owners check domain/global/region/organization grants before policy access. Location records the actual account UUID, keeps retry/version behavior, and invalidates only matching scope groups while preserving unrelated data/events.
- APISIX acceptance uses a separate disposable gateway against actual Identity, Groups, Realtime and Location HTTPS/mTLS listeners. Required CI includes that acceptance plus actual-provider MFA/policy tests.

## Executed verification

All **254 maintained test cases** passed across separate Node **24.24.0** runs; this is not a claim of one uninterrupted all-opt-in invocation.

| Run | Passed | Skips |
| --- | ---: | ---: |
| Ordinary maintained suite | 181 | 73 opt-in |
| Identity DB/session, event recovery, actual A05/A06 providers, rendered Chrome and socket/replay integration | 65 | 0 |
| Remaining Groups/Location DB and real replay-cache cases | 9 | 0 |
| Actual APISIX HTTPS/WSS/mTLS gateway | 1 | 0 |

The nine-case run overlaps two ordinary protocol tests: 181 + 65 + 9 - 2 + 1 = 254 distinct cases. Opt-in skips were subsequently exercised, not counted as passing during the ordinary run.

Root lint, root/mobile type checks and contract validation passed: 61 paths, 22 event examples and private RPC types. The first build exposed a CommonJS/ESM import mismatch in the shared admin verifier. Moving jose to the existing dynamic-import convention fixed it; server/web/admin builds and the admin credential tests then passed. Local pnpm command resolution used an ignored temporary shim; no developer environment file was modified.

Actual-provider evidence includes signup/email OTP mailbox fixtures, recipient-bound invitations, Groups/Identity mTLS, pins/replay recovery, browser sign-in/reconnect/logout, removed-viewer clearing/HTTP denial, actual logout/outbox/projection/idle-socket closure, concurrent TOTP replay rejection, five-attempt throttling, regional/global/domain denials, policy conflict/idempotency, real actor audit and unrelated-region preservation. A same-CA but unauthorized workload is denied session-status access.

The final gateway rerun additionally elevated an actual member with TOTP through APISIX, denied an out-of-scope policy read, logged out through the gateway and denied the outstanding elevated credential.

The old generic gateway test expected echo fixtures and returned 404 against the existing development stack. Its replacement A06 acceptance passed against actual providers without replacing that running gateway. The new test's Linux host-gateway mapping and local mTLS fixture settings are explicit; production still requires mTLS unconditionally.

## Images and boundaries

All four final images built successfully: `circleup-identity:na-a06`, `circleup-groups:na-a06`, `circleup-location:na-a06` and `circleup-realtime:na-a06`. Each uses its maintained Dockerfile and an isolated task-source context, avoiding unrelated Windows checkout links. All four image runtime checks executed Node **24.24.0** and verified packaged server/proto/event-schema files. This is packaging/runtime evidence; configured actual-provider acceptance executes maintained source on Node 24 rather than claiming a production deployment of those images. The last build encountered slow dependency downloads but completed successfully.

Identity migration 004 must run before admin elevation. Existing account/session/policy data is retained. Admin grants/secrets are privately provisioned; there is no public enrollment or recovery UI. Previously issued grant credentials can remain valid for their remaining five-minute lifetime after file changes, unless their session is revoked.

Email delivery remains the explicitly guarded fake mailbox in acceptance; positions/certificates are synthetic fixtures. Physical mobile-device and production rollout/certificates/email-provider acceptance remain their owning tasks. Polling/event/RPC lag is documented, with no fixed revocation latency guarantee. User databases, existing gateway containers and unrelated edits were preserved. PR review and merge delivery are recorded below; no production deployment was performed.

## Release PR delivery

[PR #32](https://github.com/Nandha1306/CircleUp/pull/32) targets release from an isolated checkout of current release, preserving newer application changes and excluding unrelated/staged user edits. Task commits are 242d5b6 and 672d0a4. The exact checkout passed `pnpm check` on Node 24 with VITEST_MAX_THREADS=2 and VITEST_MIN_THREADS=1: 283 ordinary tests passed, 105 opt-in tests were skipped, and lint/types/contracts/builds passed. An initial unrelated Media cold-load timeout under unrestricted Windows concurrency passed on the bounded rerun without editing Media code.

Hosted CI initially found the Linux non-root APISIX user could not traverse the fixture's mode-0700 TLS directory. Binding only the public CA file fixed this without widening private-directory permissions. [Run 50771921221](https://github.com/Nandha1306/CircleUp/actions/runs/50771921221) passed all jobs on head 672d0a4, including actual APISIX/MFA/WSS/mTLS, browser/provider acceptance and all six images. After the user explicitly requested review and conditional merge, assistant review found no blocking issues in credential separation, MFA replay/rate limits, scope enforcement, live revocation, migration and TLS integration. All checks were green. PR #32 was merged into release at 2026-12-21 09:46:46 UTC as 4109ed38cc16a4ac7320b79e41d7b4d2286463fa, using an exact-head guard for reviewed commit 672d0a4. Existing working-tree edits were preserved.

## Changed files

- Shared authorization: packages/member-auth/{admin,session-status,requests,server}.ts and packages/server/index.ts.
- Identity: src/admin.ts, bootstrap.ts, eligibility/server.ts, registration/migrate.ts, routes.ts, sessions/{service,tokens}.ts and migrations/004_admin_mfa.sql. An existing `Promise<vwhaoid>` typo in otp-delivery.ts was corrected to `Promise<void>` because it blocked type checking; the user's surrounding edits were preserved.
- Owners: Groups actions.ts/membership.ts; Location routes.ts; Realtime app.ts/socket.ts; corresponding README/config examples.
- Contracts/dependencies/CI: docs v2/internal.proto, docs v2/openapi.json, package.json, pnpm-lock.yaml and .github/workflows/ci.yml.
- Tests: tests/a06-{admin,gateway,providers,revocation,tls}.test.ts, tests/helpers/a05-complete.ts and tests/identity-sessions-db.test.ts.
- Learning: the existing affected Identity/Realtime lessons and service indexes, Realtime lesson 11 and this report. Learning remains under the existing local ignore rule.
