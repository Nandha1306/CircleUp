# Local code and API verification — 20 December 2026

[Verification index](README.md) · [Learning handbook](../README.md)

Scope: current checkout at a8624a1 on feat/local-development-stack, including the preserved local OTP comment edit. Docker setup implementation was paused. This is a verification/review record, not release approval and not evidence about other unmerged branches.

## Findings, ordered by action priority

### 1. Confirmed defect: Realtime route prefix disagrees with the gateway

[Realtime routes](../../services/realtime/src/routes.ts) register POST /realtime/tickets and GET /realtime/socket. [Gateway generation](../../scripts/gateway/setup.mjs) adds /v1 to every OpenAPI path and preserves it upstream; its rewrite removes untrusted headers only, not the URI prefix.

A bounded local application probe reproduced:

```text
POST /realtime/tickets     → 201 with a labeled verifier/storage fixture
POST /v1/realtime/tickets  → 404 on the same application
```

Both socket and ticket routes are affected by the prefix disagreement. The existing direct-service tests use unprefixed paths, while gateway transport tests use echo backends, so those green suites do not prove gateway-to-real-Realtime compatibility. Fix the route/forwarding agreement and add regression coverage using actual application routes before treating A04 integration as complete. No production source fix was made during this audit.

### 2. Confirmed integration gap: real Identity users cannot use Groups REST yet

[Groups actor](../../services/groups/src/actions.ts) accepts only Bearer local-1 through local-4, mapping them to fixed fixture users. Location and shared client components use the same fixture convention. The composed audit issued an actual Identity token and proved GET /v1/groups rejects it with 401.

After directly seeding matching synthetic membership in the disposable Groups database, actual CheckMembership code authorized the same real Identity user through Realtime. This verifies RPC data compatibility; it does not make the missing Groups login/creation flow implemented. Do not replace real actor checks with a permissive shortcut to make a demo pass.

### 3. Remaining application scope is still visible in code

- Media and Notifications route registration files are empty stubs in this checkout. Their probes or image builds are not feature API evidence.
- Identity implements email OTP and session APIs; phone verification, admin MFA and Identity policy editing remain documented contract entries without feature handlers. OTP delivery is a guarded fake mailbox.
- Realtime records subscriptions but has no event fan-out or retained history. Cursor requests explicitly return REPLAY_UNAVAILABLE after authorization. Proactive live invalidation remains A06; known revocation is checked on the next protected operation, with asynchronous event lag.
- Web/mobile expose Groups/maps only in development and use local identities. The admin application is a workspace placeholder. Production-build success does not demonstrate complete login/admin/device flows.

## Executed checks

1. Full Node 24 pnpm check passed: lint, root/mobile type checks, 60 contract paths, 22 event examples, 123 ordinary tests and server/web/admin builds. Its 52 opt-in tests were intentionally skipped in that command.
2. Re-ran the entire maintained Vitest suite with every opt-in flag enabled, --maxWorkers=2, separate disposable PostgreSQL databases and separate Valkey indices: **175 tests passed, zero skips, 20 test files passed**. This includes all 52 cases skipped by ordinary check.
3. Executed a composed actual-code flow: HTTP OTP request/verify with fake mailbox and PostgreSQL → signed Identity credentials → real Valkey ticket → actual socket → actual Groups CheckMembership implementation with seeded fixture membership → HTTP logout → transactional outbox → Valkey stream → Realtime consumer receipt/projection → ticket and subscription denied. This passed. Membership seeding was an explicit fixture; transport was local loopback, not deployed gateway/mTLS.
4. Exercised Location migration 002 separately on disposable schema data. Uppercase organization scope normalized correctly; disabled shares/points/pins were revoked. Conflicting case variants caused an abort without partial changes. Both scenarios passed. The maintained Location suite itself only applies migration 001.
5. Reproduced the Realtime prefix defect and Groups real-token rejection described above. These are confirmed observations despite the green maintained suite.

All database mutations were limited to named disposable audit containers. Developer databases/configuration, existing application containers and unrelated local edits were not modified. Audit containers were removed after verification. No image deployment, tracker update, peer message or release approval occurred.

## API implementation inventory

Counts describe registered feature operations, not completion percentages. Health probes and CORS preflight are excluded. Stage B domains are excluded.

| Service | Present routes / documented operations | Current boundary |
| --- | --- | --- |
| Identity | 4 / 9 | Email request/verify, refresh, logout; fake email, local connected provider setup. |
| Groups | 12 / 12 | Local fixture REST identities, real PostgreSQL behavior and membership RPC. |
| Realtime | 2 / 2 | Direct service paths; confirmed gateway prefix defect; no retained replay/fan-out. |
| Location | 7 / 7 | Local identities, PostgreSQL points/shares/pins and request-time membership checks. |
| Media | 0 / 8 | Stub. |
| Notifications | 0 / 4 | Stub. |

## Important edge cases actually covered

| Area | Executed evidence |
| --- | --- |
| OTP and registration | Wrong/expired/used code, attempt persistence, cooldown, replacement, age boundaries, malformed input, concurrent verification and rollback. |
| Sessions | Signature/claim contract correctness, exact expiry, refresh rotation/replay/concurrency, family isolation, signing failure rollback, HTTPS cookies, hostile client context and live stored revocation. |
| Eligibility | IANA date/age decisions, invalid input, missing account, dependency deadline/error and actual Groups client mTLS allow/deny. |
| Events | Same-transaction outbox, stable event identity, disjoint claims/stale fencing, transport disconnect, process exits at publication/commit/ACK boundaries, durable receipts, poison attempts and failed DLQ preservation. |
| Realtime | Concurrent ticket take, reuse, invalid frames, member/owner/outsider decisions, disabled features, provider deadline/unavailability, access expiry, known revocation, frame ordering and shutdown. |
| Groups | Readiness, access, recipient/expiry invite checks, final-seat races, membership RPC, ownership transfer and related denial paths inside the PostgreSQL acceptance case. |
| Location | Retry keys/payload conflicts, point sequence, TTL, stop/update race, expiry, outsider access, policy changes/scope case handling and request-time revocation. |

## Coverage gaps and limits

Passing 175 named tests is finite evidence, not proof of every possible edge case. No coverage percentage was measured.

- Real gateway → feature-service acceptance with configured application providers is missing; transport echo tests do not substitute for it.
- Realtime queue/connection/group/output-buffer limits are implemented but lack dedicated saturation/race acceptance tests. Admission has a small unit window test; replica-wide limits are not proven.
- Real ticket-store outage/restart behavior, full deployed Groups client mTLS interoperability, CA/key rotation and revocation-lag policy need dedicated integration evidence. Existing Identity eligibility mTLS evidence covers a different RPC boundary.
- UI browser interactions, physical Android permissions/background behavior, offline recovery and end-to-end real Identity login through Groups/maps have not been exercised by this audit.
- Production delivery providers, broker data-loss recovery, retention/redrive horizons and complete load/latency guarantees are not certified.
- Location and Groups database suites contain many assertions inside one test each. Their test counts should not be mistaken for a complete per-endpoint success/denial/dependency matrix.

## Recommended next work

First fix the confirmed Realtime prefix defect and add a gateway-path regression. Next establish a real Identity actor boundary for Groups/Location and their clients, keeping fixture-only behavior explicit. Then implement A05/A06 and fill the missing API/UI/provider work according to ownership. Complete saturation, real gateway and device acceptance before release approval. Keep Docker environment work separate until the correctness priorities are agreed.

## Learning takeaway

An automated test proves the scenario it actually runs. A schema validator proves a contract parses, not that every documented route exists. A successful image build proves packaging, not working dependencies. A healthy process does not prove readiness, and a ready service does not prove complete business integration. The prefix defect is a concrete example of why a realistic composed flow is needed in addition to isolated unit suites.

## A05 follow-up

The previously confirmed Realtime prefix defect is corrected on feat/na-a05-replay-client: service handlers and gateway now agree on /v1/realtime paths, and regression coverage rejects the obsolete unprefixed ticket endpoint. The remaining actor/provider/screen integration gaps listed above are still explicit. This follow-up does not retroactively change the original audit observations or claim deployed gateway acceptance.
