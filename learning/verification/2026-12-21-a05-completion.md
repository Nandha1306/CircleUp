# A05 completion verification · 21 December 2026

## Implemented scope

Groups and Location now persist events on their owner transactions and run separate stable-ID publishers. Realtime consumes the real owner streams into bounded safe replay metadata. Actual Identity sessions, Groups eligibility/membership and authorized Location snapshots are wired into web member mode and the mobile host. Legacy demo mode remains explicitly separate. Service images package the API, migration and worker entry points; CI includes actual-provider/browser acceptance.

Read [09: producers/member verification](../services/realtime/09-producers-and-member-access.md) and [10: signed-in screen code/logic](../services/realtime/10-member-screens-and-verification.md), after lessons 05–08.

## Successful evidence

- `pnpm check` passed lint, root/mobile types, contracts, 167 ordinary tests and server/web/admin builds. It deliberately skipped 69 opt-in tests; these are not counted as passing integration evidence.
- `A05_FULL_TEST=1 A05_BROWSER_TEST=1` with disposable owner PostgreSQL databases and Valkey: `vitest run tests/a05-complete.test.ts tests/member-session.test.ts` passed **10 tests**, zero skips. The six full-provider tests additionally passed inside the later regression run before infrastructure failed.
- Actual native adapter: signup three users, join with recipient-bound invitations and mTLS Identity age eligibility, obtain one-use ticket, subscribe through actual Groups RPC, fetch actual Location snapshots, receive an automatically published pin, retry the same request without another pin/event, expire replay history/reconnect/reload, then remove the subscriber and observe clearing/HTTP denial.
- Actual rendered browser: Chrome on Windows, real member login/cookies, create a group, join through real APIs, automatically receive a pin, disconnect only the feature socket, expire replay history, observe a new ticket and resync_required, reload an actual snapshot and sign out. Email delivery and disposable keys/certificates are fixtures; no synthetic snapshot provider is substituted.
- Failure/lifecycle cases: outbox rollback; failed publication retained and retried with stable business ID; valid cache-outage work remains pending; malformed event reaches quarantine after five failures; fixture/admin credentials denied; refresh serialized for concurrent callers; browser versus native credential transports; stale refresh cannot restore logout.
- All ten Groups/Location/Realtime API, worker and migration entry points bundled successfully with the same esbuild options used by the Dockerfiles. This is bundle evidence, not a successful image build/startup claim.

## Recovered hosted verification and local interruption history

The whole maintained suite ran with all opt-in flags on a disposable instance. It reached 225 passes, then Docker reported EIO/EROFS (I/O/read-only filesystem), the engine disconnected and PostgreSQL connections failed. The interrupted run ended with 5 failed tests and 6 skips. Do not count it as a successful full regression. Updated Groups/Location/Realtime image builds were also interrupted at dependency installation with Docker EOF/storage errors.

Read-only diagnosis showed C: had zero free bytes and Docker Desktop could not start; D: still had space. Nandha is freeing space and restarting Docker. No unrelated files, user databases or existing containers were deleted. After recovery, start only the owned disposable fixtures, rerun the all-opt-in suite, then build the changed images one at a time. Hosted CI subsequently passed all jobs; the user also requested an explicit local engine/test rerun, now in progress.

`adb devices` found no attached device. Physical Android/iOS and deployed gateway-to-provider mutual TLS interoperability remain unverified. [Hosted CI 50724985320](https://github.com/Nandha1306/CircleUp/actions/runs/50724985320) completed successfully at e273834: PR format, normal checks, Identity DB, event/replay/actual-provider browser acceptance, all six service images, gateway transport and final gate passed. The browser screenshot artifact was downloaded and inspected, showing connected state plus both the original and recovered pins.

The Identity email adapter remains FakeOtpMailbox in local acceptance. The park uses explicitly chosen simulated positions, not device GPS. Native refresh/access state is memory-only; persistent secure-device storage is a future owning-auth integration. A06 proactive policy/revocation/TLS integration remains separate.

## Isolation and rerun

Owned fixtures: circleup-a05-complete-postgres (PostgreSQL 16, loopback 50822) and circleup-a05-complete-valkey (Valkey 8.1, loopback 60898). Databases: circleup_identity, circleup_groups, circleup_location and circleup_realtime. Credentials are disposable fixture values, never developer credentials. Streams/tickets/replay use separate Valkey indices. Tests use temporary certificates and do not edit user env files.

Use IDENTITY_DB_TEST/EVENTS_TEST/REALTIME_TEST/REPLAY_TEST/A05_FULL_TEST/A05_BROWSER_TEST=1 and the existing explicit fixture flags, with the isolated connection variables. `pnpm exec vitest run --maxWorkers=1` avoids schema/projection test overlap. Do not run image dependency installation against the same constrained Docker engine concurrently with timing-sensitive acceptance.

## Delivery

Changes are split into b13d600 (owner feeds/member verification), 1fbe88a (member screens/session lifecycle) and e273834 (actual-provider/browser CI). They update existing PR #25 against release. User workbook, OTP console-comment, Postman and output edits remain excluded. Learning files remain local under the existing ignore rule.
