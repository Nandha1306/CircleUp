# Nandha: task A01 to A08

[Task index](README.md) | [Previous](00-language.md) | [Next](02-pavi.md)

Read these sections in numeric order. Source presence means implemented code exists; it does not by itself mean the task is signed off. Verification is recorded separately in [integration evidence](05-integration.md).

The CU-040/CU-041 gap review, self-profile implementation and today's task evidence are in [07 · Identity closeout](07-identity-closeout.md). Unresolved CU-096 provider/content contracts are explicitly proposed in [08 · Delivery decisions](08-delivery-decisions.md).

## NA-A01 · Identity contract and local policy

**Task goal:** Implement email OTP contract and registration-age defaults in Identity. Agree verified-contact claims with Pavi.

**Source:** [services/identity/src/request-email-otp.ts](../../services/identity/src/request-email-otp.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  async request(email: string): Promise<RequestEmailOtpResult> {
    const issued = await this.otp.issue(email);
    if (!issued.issued) {
      return { sent: false, reason: issued.reason, retryAfterMs: issued.retryAfterMs };
    }
    try {
      await this.delivery.send({ recipient: email.trim(), code: issued.code, expiresAt: issued.expiresAt });
      // Do not let the plaintext delivery object escape into a future HTTP response.
      return { sent: true };
    } catch {
      // A provider may have delivered before failing. Keep the challenge/cooldown; do not retry blindly.
      return { sent: false, reason: 'DELIVERY_FAILED' };
    }
  }
}
```

**Language and syntax:** `Promise<RequestEmailOtpResult>` describes the eventual result of an asynchronous function. `await` pauses this function until the promise settles. `{ sent: true }` creates an object; it deliberately excludes the code.

**Business logic and order:** Email enters request(), which awaits OTP issuance before calling delivery. A cooldown result returns without sending another code. If delivery fails after the provider may have accepted it, retaining the challenge prevents an unsafe blind resend.

**Before → after:** this task adds identity contract and local policy to its dependencies (Fake mailbox and clock). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Request a code twice quickly. Explain why the second request must not send another email.

**Acceptance target:** Expired OTP and invalid age rejected. This is the target from planning, not a claim that every environment has passed.

## NA-A02 · Sessions and join eligibility

**Task goal:** Implement JWT verification, refresh rotation and CheckJoinEligibility. Keep DOB private.

**Source:** [services/identity/src/sessions/service.ts](../../services/identity/src/sessions/service.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export class SessionService implements SessionOperations {
  /** Use a fixed absolute login lifetime; rotation never extends the family indefinitely. */
  constructor(
    private readonly repository: SessionRepository,
    private readonly tokens: AccessTokens,
    private readonly now: () => number = Date.now,
    private readonly lifetimeMs = 30 * 24 * 60 * 60_000,
  ) {
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0) {
      throw new Error('Invalid refresh lifetime');
    }
  }

  /** Require migrated storage before accepting login/session operations. */
  async ready(): Promise<void> {
    await this.repository.ready();
  }

```

**Language and syntax:** `class` groups state and methods. Constructor parameters marked `private readonly` create properties that methods may read but callers cannot replace. `() => number` is a function type: no arguments, numeric result. Injecting a clock makes expiry tests predictable.

**Business logic and order:** Registration creates a server-side login session. Access credentials identify that login; refresh rotates its longer-lived credential. Replay of an already rotated credential revokes the family. Join eligibility reads private account data inside Identity and returns a decision rather than date of birth.

**Before → after:** this task adds sessions and join eligibility to its dependencies (Synthetic keys). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Trace login, refresh, then reuse of the old refresh credential through service.ts and repository.ts.

**Acceptance target:** Replay revokes session; age boundaries tested. This is the target from planning, not a claim that every environment has passed.

## NA-A03 · Event outbox and deduplication

**Task goal:** Define stable event IDs, outbox commit and consumer receipts. Recover pending stream messages.

**Source:** [services/identity/src/events/publisher.ts](../../services/identity/src/events/publisher.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  async tick(afterPublish?: (claim: OutboxClaim) => Promise<void>): Promise<number> {
    const claims = await this.repository.claim();
    for (const claim of claims) {
      try {
        await this.stream.publish(JSON.stringify(revocationEvent(claim.payload)));
        await afterPublish?.(claim);
        await this.repository.published(claim);
      } catch {
        // Unknown publish outcomes are retried with the original UUID, never declared successful.
        await this.repository.retry(claim);
      }
    }
    return claims.length;
  }
}
```

**Language and syntax:** `async` produces a promise. An optional parameter written `afterPublish?` can be absent. The callback exists to test failure between external delivery and persistence; it is not another business action.

**Business logic and order:** A database transaction stores the business change and its outgoing event together. The publisher claims pending work, publishes it, and records success. A crash between publish and success can deliver twice, so the consumer stores a durable receipt keyed by event ID.

**Before → after:** this task adds event outbox and deduplication to its dependencies (Valkey fixture). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Explain why deleting an event before publishing it could lose a revocation.

**Acceptance target:** Duplicate event applies once after restart. This is the target from planning, not a claim that every environment has passed.

## NA-A04 · Realtime tickets and subscriptions

**Task goal:** Issue one-use tickets; verify member role before subscribe and replay.

**Source:** [services/realtime/src/tickets.ts](../../services/realtime/src/tickets.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  async issue(actor: Actor): Promise<{ ticket: string; expiresAt: string }> {
    await this.active(actor);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = Math.min(actor.expiresAt, Date.now() + this.lifetimeMs);
    if (!await this.storage.save(ticket, { ...actor, ticketExpiresAt: expiresAt })) {
      throw new RealtimeError(503, 'DEPENDENCY_UNAVAILABLE');
    }
    return { ticket, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Consumption remains final even if the subsequent revocation check fails. */
  async consume(ticket: string): Promise<Actor> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw new RealtimeError(401, 'INVALID_TICKET');
    const actor = await this.storage.take(ticket);
    if (!actor || actor.ticketExpiresAt <= Date.now()) throw new RealtimeError(401, 'INVALID_TICKET');
    await this.active(actor);
    // Ticket expiry governs authentication only; authenticated sockets must retain access expiry.
    return actor;
```

**Language and syntax:** `Promise<{ ticket: string; expiresAt: string }>` means an eventual object with two string properties. `await` enforces the order of revocation checks and storage. Read consume() next to see the opposite direction.

**Business logic and order:** The client authenticates an HTTP ticket request first. The ticket is short-lived and consumed once when opening a socket. A ticket establishes the actor, but each subscription still checks membership; possessing a login does not grant access to every group.

**Before → after:** this task adds realtime tickets and subscriptions to its dependencies (Membership RPC fixture). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Use the same ticket twice and locate the test proving that only the first connection is admitted.

**Acceptance target:** Reused ticket and outsider subscription denied. This is the target from planning, not a claim that every environment has passed.

## NA-A05 · Replay and UI socket client

**Task goal:** Implement group cursor, gap recovery and web/mobile subscription helper.

**Source:** [packages/realtime-client/client.ts](../../packages/realtime-client/client.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export class RealtimeClient {
  private readonly groups = new Map<string, GroupState>();
  private socket?: SocketTransport;
  private controller = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private deadline?: ReturnType<typeof setTimeout>;
  private watchdog?: ReturnType<typeof setTimeout>;
  private generation = 0;
  private attempt = 0;
  private stopped = true;
  private authenticated = false;
  private pendingGroup?: string;
  private queue: ServerFrame[] = [];
  private draining = false;

  /** Reject accidentally shared actor instances and transport credentials in socket URLs. */
  constructor(private readonly options: ClientOptions) {
    const url = new URL(options.socketUrl);
```

**Language and syntax:** `private` marks internal state. A property ending in `?` may be undefined. `Map` stores values by key; keeping group state separate prevents one group cursor from overwriting another.

**Business logic and order:** The client owns reconnect, subscriptions and replay state. A retained cursor lets it request changes after disconnect. If history is no longer retained, it reloads an authorized snapshot instead of assuming its old screen is current.

**Before → after:** this task adds replay and ui socket client to its dependencies (Pavi membership RPC). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Trace a location change through group-feed.ts, replay.ts and the client snapshot callback.

**Acceptance target:** Reconnect reloads expired cursor. This is the target from planning, not a claim that every environment has passed.

## NA-A06 · Revocation and TLS integration

**Task goal:** Connect real auth, membership and scoped policy invalidation; review private TLS boundaries.

**Source:** [packages/member-auth/requests.ts](../../packages/member-auth/requests.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function installMembers(
  app: FastifyInstance,
  phase: 'onRequest' | 'preHandler' = 'preHandler',
): void {
  const status = SessionStatusClient.configured();
  app.addHook('onClose', async () => status.close());
  const ready = (async () => {
    const { importSPKI } = await import('jose');
    const configuration = {
      publicKey: await importSPKI(readFileSync(process.env.MEMBER_JWT_PUBLIC_KEY_FILE!, 'utf8'), 'ES256'),
      issuer: process.env.MEMBER_JWT_ISSUER ?? '',
      audience: process.env.MEMBER_JWT_AUDIENCE ?? '',
      keyId: process.env.MEMBER_JWT_KEY_ID ?? '',
    };
    return { member: new PublicActorVerifier(configuration), admin: new PublicAdminVerifier(configuration) };
  })();
  // Observe configuration errors immediately as well as through Fastify startup.
  void ready.catch(() => {});
```

**Language and syntax:** The parameter `phase: 'onRequest' | 'preHandler'` accepts only two string values. `= 'preHandler'` supplies the default. Fastify runs onRequest before parsing the body and preHandler after validation. A WeakMap associates data with the request without trusting user headers.

**Business logic and order:** The request hook verifies the credential, checks the live session through private Identity RPC, then stores a principal associated with that request. Business handlers consume that principal. Media selects onRequest so authentication precedes its upload hook and body buffering.

**Before → after:** this task adds revocation and tls integration to its dependencies (Gateway and provider environment). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Explain why Media must not wait until preHandler to authenticate an onRequest upload check.

**Acceptance target:** Removed member stops receiving updates. This is the target from planning, not a claim that every environment has passed.

## NA-A07 · CI and security evidence

**Task goal:** Run required checks and review peer PRs; confirm production fixture guards.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** CI green and denial cases attached.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.

## NA-A08 · MVP demonstration and handoff

**Task goal:** Record candidate digest, findings and remaining release evidence with Niviya.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** Signed-off or explicit failed criterion.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.
