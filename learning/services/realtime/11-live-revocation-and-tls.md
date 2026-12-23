# 11 · A06 live revocation and private TLS

[Previous: member screens](10-member-screens-and-verification.md) · [Index](README.md) · Next: future service integrations

## Before and after

| Decision | Before | Now |
| --- | --- | --- |
| Idle authenticated socket | Waited for access expiry | Checks session projection every pass |
| Subscription without replay | Checked at subscribe | Rechecks membership and availability |
| Removal during replay read | Earlier decision allowed response | Rechecks before sending |
| Poll authorization failure | Became dependency error | Keeps safe authorization code |
| Actual-provider membership test | Local plaintext RPC | Actual Groups/Location/Realtime mTLS |
| Policy credentials | Local admin fixture | Provisioned MFA, signed short-lived grants and scope checks |
| Groups/Location logout checks | Signature only | Identity live-session RPC over authorized mTLS |
| Regional policy events | Reloaded unrelated groups too | Only matching region/organization groups are invalidated |

Sources: [socket.ts](../../../services/realtime/src/socket.ts), [Groups listener](../../../services/groups/src/membership.ts), [HTTPS listener](../../../services/realtime/src/app.ts), [provider setup](../../../tests/helpers/a05-complete.ts).

## Code and execution order

An `async` function returns a promise, representing work that finishes later. `await` pauses that function while other work runs. Groups could remove U1 while Realtime waits for its cache read.

```ts
await this.authorize(groupId);
if (this.closed) return;
```

This actual block runs after replay I/O, including the catch-up fallback read. `this` means the current connection; `closed` means cleanup already ran. `return` exits before sending. If U1 loses G1 during the read, the fresh owner decision rejects the buffered page. Separate service calls still are not one atomic transaction.

```ts
if (this.actor) await this.tickets.active(this.actor);
for (const groupId of this.subscriptions) {
  if (this.closed) break;
  if (this.replay) await this.deliver(groupId);
  else await this.authorize(groupId);
}
```

`for...of` visits collection values; `break` exits the loop. The first line checks sockets with zero subscriptions too. The loop checks groups even without replay. The existing promise queue serializes calls; the timer schedules the next pass after completion. Each instance checks its own connections, without expecting one shared consumer group to broadcast to every process.

```ts
const code = error instanceof RealtimeError ? error.code : 'DEPENDENCY_UNAVAILABLE';
this.fail(code, code === 'DEPENDENCY_UNAVAILABLE' ? 1011 : 1008);
```

`instanceof` checks an object's class. `condition ? a : b` chooses a when true, otherwise b. Known errors retain INVALID_SESSION/SUBSCRIPTION_DENIED so clients clear protected views; unknown provider errors receive a safe dependency category. Socket closure also triggers clearing/recovery when the last error frame is lost.

## TLS settings and migration

TLS encrypts connections and verifies server identity. Mutual TLS (mTLS) also verifies the caller's certificate. A certificate authority (CA) signs trusted certificates. Tests use disposable certificates without changing the machine trust store.

```ts
const tlsDirectory = process.env.REALTIME_TLS_DIR ?? '/run/tls';
```

`??` uses the right value when the left is null or undefined. Realtime loads key.pem, cert.pem and ca.pem here and still requires verified client certificates in production. Groups' GROUPS_MEMBERSHIP_TLS_DIR enables mTLS even in explicit local mode. Existing deployment mounts retain `/run/tls`; local Groups fixtures without the setting retain plaintext loopback. No database migration is added.

The actual-provider helper gives Groups a server certificate and Location/Realtime a trusted client certificate. Its existing Identity eligibility mTLS remains. Listeners and owner decisions are real; certificates and OTP email delivery are fixtures.

## Verification

Run `pnpm exec vitest run tests/a06-revocation.test.ts tests/a06-tls.test.ts`. Actual sockets/listeners use memory authorization/storage fixtures. Cases cover idle revocation, membership/availability denial, outages, replay races, multiple instances and TLS certificate/hostname checks.

With isolated A05 databases/Valkey, set `A05_FULL_TEST=1` and run `pnpm exec vitest run tests/a05-complete.test.ts tests/a06-providers.test.ts --maxWorkers=1`. Actual signup/logout publishes Identity's outbox, commits Realtime's projection, closes an idle socket and denies new tickets. Actual Groups removal clears a view and denies Location snapshots.

Final commands, runtime versions and evidence are recorded in [A06 verification](../../verification/2026-12-21-a06-completion.md). Ordinary test skips are not integration successes. The new A06 gateway suite creates an isolated APISIX container and uses actual owner APIs; it does not replace the running development gateway or require echo fixtures.

APISIX runs as its own non-root user. On Linux, the private temporary TLS directory has mode 0700 and cannot be traversed by that container user. The gateway fixture therefore mounts only the public ca.pem file at /run/tls/ca.pem, with the certificate/key values already supplied through the generated gateway configuration. This preserves the host directory's private permissions rather than widening access to its secrets.

## Admin login and live owner checks

Migration `004_admin_mfa.sql` adds Identity-owned attempt/replay state. Run `pnpm identity:migrate` before using the endpoint. Existing sessions and policy versions are retained. Identity reads `IDENTITY_ADMIN_GRANTS_FILE` at each elevation; an operator provisions the already-registered account UUID, a private Base32 authenticator secret and up to 32 grants. There is no public self-enrollment or self-granted role.

```json
[{"accountId":"REGISTERED_ACCOUNT_UUID","secret":"PRIVATE_BASE32_SECRET","grants":[{"domain":"location","type":"region","id":"IN"}]}]
```

Replace these placeholders in a private mounted file, never a committed file. Provision the same secret into the administrator's authenticator through a private operator process. Use a separate trusted channel to verify the administrator before granting authority. The implemented approach is intentionally operator-managed; replace it with audited managed provisioning when the owning Admin feature is approved. It does not implement recovery codes or an enrollment UI.

1. Sign in through the existing email OTP flow. Keep the member access token in memory.
2. POST `/v1/auth/admin/session` with `{ "code": "123456" }` and the normal web/mobile session protection. The code here is an example, not a working credential.
3. Identity confirms the live session and provisioned account, then checks TOTP using the established [OTPAuth API](https://hectorm.github.io/otpauth/classes/TOTP.html).
4. Use the returned `accessToken` as Bearer on owner policy endpoints. The response has `expiresIn: 300`; repeat MFA after expiry. There is no elevated refresh token.

```ts
const delta = /^\d{6}$/.test(code) ? totp.validate({ token: code, timestamp, window: 1 }) : null;
if (delta === null) throw new IdentityError(401, 'INVALID_MFA', 'Invalid authentication code');
const counter = totp.counter({ timestamp }) + delta;
```

The regular expression accepts exactly six digits. `condition ? a : b` selects a or b. TOTP means a time-based one-time password. The library returns zero for the current interval, -1/+1 for the permitted neighboring interval, or null for rejection. Zero is valid, so the explicit null comparison matters. A 30-second interval and a one-interval window tolerate limited clock drift.

```sql
UPDATE identity.admin_mfa_state SET last_counter=$2
WHERE account_id=$1 AND last_counter<$2 RETURNING account_id
```

This atomic update consumes only a newer interval. Two instances racing with the same code cannot both elevate. The separate durable attempt counter allows five attempts per account per five-minute window; rejected requests cannot roll back that counter. Successful issuance rechecks the member session after MFA I/O. Codes/secrets never enter tokens, logs, policy audits or streams.

Admin tokens use `typ: admin+jwt`, the configured audience plus `:admin`, `amr: ['otp','totp']`, and signed grants. `amr` records the completed authentication methods. Owners reject member tokens on policy routes and reject admin tokens on ordinary member routes. Region IN authority cannot edit US, global defaults or Groups policies. Organization grants match the normalized organization UUID exactly; only an explicit global grant covers narrower scopes. Groups currently supports global policy only, so narrower Groups edits remain unsupported rather than being promoted to global.

```ts
return actor.grants.some(grant => grant.domain === domain && (
  grant.type === 'global' || grant.type === scope.type && grant.id?.toLowerCase() === scope.id?.toLowerCase()
));
```

`.some` returns true if at least one grant matches. The arrow function receives one grant and returns the condition's result; `&&` requires both sides, while `||` accepts either. `?.` calls the lowercase conversion only when an ID exists. Checking domain first prevents Location authority from becoming Groups authority. The global alternative is inside that domain check, so a global Location grant still cannot edit Groups.

```ts
const actor = await (await ready).admin.verify(token);
await status.check(actor.userId, actor.sessionId);
admins.set(request, actor);
```

The first await gets configured verification providers; the second verifies the token before using claims. The live check then asks Identity's private `SessionStatusService.CheckSession`, with a 1.2-second deadline, whether this account/session binding is still active. Only then is the request associated with its admin identity. Normal Groups/Location member requests use the same live check after member verification. No owner reads Identity's database.

Identity serves session status on its existing private 9101 listener. Besides TLS chain verification, it authorizes the caller certificate fingerprint. `IDENTITY_SESSION_CLIENT_FINGERPRINTS` lists permitted workloads, defaulting to the existing Groups fingerprint. Owners configure `MEMBER_IDENTITY_TARGET` and `MEMBER_IDENTITY_TLS_DIR`; separate workload certificates should be provisioned in deployment. Logout immediately denies subsequent owner HTTP/admin requests; RPC outages fail closed with 503. Realtime's projection still has event-delivery lag.

Location checks scope before policy reads/writes, uses the actual account UUID for idempotency and audit, and commits the policy, audit and replay-safe invalidations together. Regional/organization edits select only matching share/pin groups. Disabled shares stop, points/pins are removed according to existing policy behavior, and affected clients reload authorized snapshots. Unrelated regions keep both their data and event counts. Re-enabling does not restore removed location data. Expected-version conflicts remain 409; retries with the same key/payload retain their original result.

## Limits and extension

Configured polls start one second after the previous pass. Queue/RPC time and Identity delivery lag add delay; no fixed latency is promised. Extra authorization increases RPC load. Measure before scaling. A future event-driven wake-up optimization must retain periodic recovery checks for missed signals.

Grant-file changes apply on the next elevation; previously issued grants can remain usable for their remaining five-minute token lifetime unless the underlying session is revoked. Production email delivery, enrollment approval, managed MFA enrollment/recovery, physical-device acceptance and deployment of production certificates remain their owning tasks. Local acceptance proves actual software with disposable resources, not a production rollout. `CIRCLEUP_LOCAL_MTLS=1` is only for explicit local HTTPS fixtures; production still requires mTLS unconditionally.

Troubleshooting: missing certificates fail configuration; owner outages close sockets with DEPENDENCY_UNAVAILABLE. Keep verification enabled. Exercise: trace U1's removal during cache I/O without the second check. Interview question: why does checking only replay subscriptions miss idle authenticated sockets?

[Next: Scoped policy invalidation](12-policy-invalidation.md)
