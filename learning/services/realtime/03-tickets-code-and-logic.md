# 03 · NA-A04 tickets: learn the code and logic together

[Previous: Design and status](02-tickets-and-subscriptions-plan.md) · [Index](README.md) · [Next: Socket and membership](04-socket-and-membership-code-and-logic.md)

**Study goal:** Explain how a trusted access identity becomes a short-lived, single-use socket credential without sharing Identity's database or private signing key.

## Before and after

A03 persisted revoked sessions in Realtime's own database. A04 adds an authenticated ticket endpoint and a socket protocol. A ticket is a random temporary secret, not a new JWT. Socket history and reconnect helpers remain A05; immediate live provider invalidation remains A06.

## Syntax before logic

Read [TypeScript foundations](../identity/00-reading-typescript.md) first if needed. A class groups stored state and methods. A constructor initializes an object created with new. Constructor parameter properties are shorthand: constructor(private readonly storage: TicketStorage) both accepts the parameter and creates this.storage. Expanded, declare private readonly storage: TicketStorage, then assign this.storage = storage inside the constructor. readonly prevents replacing the reference; it does not freeze the storage service.

async functions return a Promise, representing a later result. await waits for that result before the next step inside this function. Promise<void> completes without an application value. An interface describes shape at compile time; JSON from a network still requires validation. Optional ? means a field may be absent. The spread {...actor, ticketExpiresAt} copies actor properties and adds one field; it does not modify the original actor.

Language tools express operations. jose supplies established JWT verification, ioredis supplies Valkey commands, and this project's business rules decide token purpose, deadlines, revocation and consumption order.

## Concrete values to trace

Alice has user U1, login S1 and an access token expiring at 12:15 UTC. At 12:00, POST /v1/realtime/tickets returns T and a ticket expiry of 12:00:30. Valkey stores a digest key for T with U1, S1, access expiry 12:15 and ticket expiry 12:00:30. The socket authenticates at 12:00:10. GETDEL removes T; a second socket cannot use it. The authenticated socket retains 12:15 as its access deadline, not 12:00:30. Ticket expiry only limits when authentication may start.

Browser requests use the access token already returned by Identity in memory. Its cookies use /v1; they are not the credential transport for this endpoint. Use an exact trusted Origin, X-CircleUp-Client: web, Bearer access token and fetch credentials: omit. Do not move it to localStorage. Native/Postman uses mobile plus Bearer, with no Origin or cookies. Missing socket Origin is allowed for native clients but never removes the one-use ticket requirement.

## packages/member-auth/server.ts and services/realtime/src/auth.ts

Only public verification material is needed. Realtime never signs a token or reads Identity account/session tables.

[Shared verifier source](../../../packages/member-auth/server.ts) · [Realtime transport/re-exports](../../../services/realtime/src/auth.ts). A05 extracted the existing verifier for Groups/Location reuse and returns verified email as well; no private key is shared.

### Data shapes

```ts
export interface Actor {
  userId: string;
  sessionId: string;
  expiresAt: number;
  email?: string;
}
```

```ts
export interface ActorVerifier {
  verify(token: string): Promise<Actor>;
}
```

An interface describes required properties during TypeScript checking. It does not validate incoming JSON or create a database table. A literal union permits only listed names in checked code; runtime validation still matters. The types here keep provider boundaries explicit.

### constructor

```ts
/** Public status/code stay separate from the private provider error that triggered them. */
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
```

RealtimeError stores a safe status/code on an Error; super initializes Error. PublicActorVerifier receives trusted key/issuer/audience/key ID from startup configuration. These values never come from an incoming JWT. Invalid configuration fails before serving requests.

### constructor

```ts
/** Accept trusted verification policy at startup, never from the submitted token. */
  constructor(private readonly config: {
    publicKey: CryptoKey;
    issuer: string;
    audience: string;
    keyId: string;
  }) {
    if (!config.issuer || !config.audience || !config.keyId) {
      throw new Error('Invalid token configuration');
    }
  }
```

RealtimeError stores a safe status/code on an Error; super initializes Error. PublicActorVerifier receives trusted key/issuer/audience/key ID from startup configuration. These values never come from an incoming JWT. Invalid configuration fails before serving requests.

### verify

```ts
verify(token: string): Promise<Actor>;
```

await jwtVerify before reading actor claims. The library checks the established signature, expiry, token purpose, issuer and audience. The following if checks project-specific field types, UUID shape, verified email, configured key ID and sensible times. An assertion/decoded payload alone would not supply these checks. Return only userId, sessionId and access expiry in milliseconds: JWT exp uses seconds, so multiply by 1000. Any verification failure becomes a fixed INVALID_SESSION error; never expose the submitted credential or raw library error.

### ticketCredential

```ts
/** Browser requests use in-memory bearer tokens because Identity cookies are scoped to /v1. */
export function ticketCredential(request: FastifyRequest, webOrigin: string): string {
  const client = request.headers['x-circleup-client'];
  const origin = request.headers.origin;
  const permitted = client === 'web' && origin === webOrigin || client === 'mobile' && !origin;
  if (!permitted || request.headers.cookie) throw new RealtimeError(403, 'INVALID_CLIENT_CONTEXT');
  const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];
  if (!token || token.length > 8192) throw new RealtimeError(401, 'INVALID_SESSION');
  return token;
}
```

Read transport headers first. The && clauses mean both conditions must hold; || permits either the web or native case. Reject cookies and a false web Origin before calling the verifier. The regular expression accepts exactly one Bearer token without whitespace. Optional chaining ?. reads the capture only if the expression matched. A length limit bounds credential parsing. This extracts a string; verification still happens separately.

## services/realtime/src/tickets.ts

TicketStorage lets business logic work with either the real Valkey adapter or a clearly labeled memory test fixture. TicketRecord separates access expiry from ticket expiry.

[Open actual source](../../../services/realtime/src/tickets.ts).

### Data shapes

```ts
export interface TicketStorage {
  ready(): Promise<void>;
  save(ticket: string, actor: TicketRecord): Promise<boolean>;
  take(ticket: string): Promise<TicketRecord | undefined>;
  close(): void;
}
```

```ts
export interface TicketRecord extends Actor {
  ticketExpiresAt: number;
}
```

An interface describes required properties during TypeScript checking. It does not validate incoming JSON or create a database table. A literal union permits only listed names in checked code; runtime validation still matters. The types here keep provider boundaries explicit.

### constructor

```ts
/** Configure bounded transport with validated TLS or an explicit local fixture exception. */
  constructor(url: string) {
    const address = new URL(url);
    const local = process.env.REALTIME_LOCAL_FIXTURE === '1' && process.env.NODE_ENV !== 'production' &&
      ['127.0.0.1', 'localhost'].includes(address.hostname);
    if (address.protocol !== 'rediss:' && !(local && address.protocol === 'redis:')) {
      throw new Error('Ticket storage requires TLS');
    }
    const tls = valkeyTlsOptions(address.protocol, address.hostname, {
      caFile: process.env.REALTIME_VALKEY_CA_FILE,
      certFile: process.env.REALTIME_VALKEY_CERT_FILE,
      keyFile: process.env.REALTIME_VALKEY_KEY_FILE,
    });

    this.client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      connectTimeout: 2000,
      commandTimeout: 2000,
      ...(tls ? { tls } : {}),
    });
    this.client.on('error', () => {});
  }
```

`valkeyTlsOptions` ([valkey-tls.ts](../../../packages/events/valkey-tls.ts)) builds the TLS settings. A CA file lets us verify the server. Mutual TLS (mTLS) also makes us prove who we are, using `REALTIME_VALKEY_CERT_FILE` and `REALTIME_VALKEY_KEY_FILE`. Set both or neither: half an identity, or a certificate on a non-TLS address, stops startup. It returns `undefined` for the local `redis://` fixture.

ValkeyTickets validates rediss TLS, except an explicitly opted-in non-production loopback fixture. TLS certificate verification remains enabled; optional CA bytes extend trust. Lazy connection, disabled offline buffering, zero automatic retry and two-second command/connect bounds make failure visible to the application. Its error listener avoids leaking raw URLs. TicketService stores its injected storage/revocation checker and validates the proposed lifetime: default 30 seconds, permitted 1–60 seconds. The constructors open no database migration.

### ready

```ts
/** Readiness reconnects explicitly after an outage instead of buffering credentials. */
  async ready(): Promise<void> {
    if (['wait', 'end'].includes(this.client.status)) await this.client.connect();
    await this.client.ping();
  }
```

If the client has not connected or ended after failure, explicitly reconnect, then PING. A configured URL is not readiness. The adapter calls this before credential operations too so a later request can recover after an outage. Errors propagate to the route/socket safe error boundary.

### key

```ts
/** Store only a digest key so a key listing does not disclose usable tickets. */
  private key(ticket: string): string {
    return `realtime:ticket:${createHash('sha256').update(ticket).digest('hex')}`;
  }
```

createHash uses the established SHA-256 library operation to derive a non-usable key label from the random ticket. It is not token verification. Return a namespaced key rather than storing the usable ticket as a searchable Valkey key. Never log either the usable credential or stored actor record.

### save

```ts
/** SET NX prevents accidental replacement; TTL cannot exceed the access credential lifetime. */
  async save(ticket: string, actor: TicketRecord): Promise<boolean> {
    await this.ready();
    const remaining = actor.ticketExpiresAt - Date.now();
    if (remaining <= 0) return false;
    return await this.client.set(this.key(ticket), JSON.stringify(actor), 'PX', remaining, 'NX') === 'OK';
  }
```

Compute remaining ticket milliseconds and reject a nonpositive lifetime. SET writes the JSON record with PX expiry and NX, meaning only if the key is absent. The value includes access and ticket deadlines separately. Return true only for OK. JSON.stringify serializes the object; it does not encrypt it, so restrict Valkey access/TLS. A collision fails instead of replacing an existing ticket.

### take

```ts
/** GETDEL is atomic across processes: exactly one racing consumer receives the value. */
  async take(ticket: string): Promise<TicketRecord | undefined> {
    await this.ready();
    const value = await this.client.getdel(this.key(ticket));
    if (!value) return undefined;
    const actor = JSON.parse(value) as TicketRecord;
    if (!uuid.test(actor.userId) || !uuid.test(actor.sessionId) ||
        !Number.isFinite(actor.expiresAt) || !Number.isFinite(actor.ticketExpiresAt)) {
      throw new Error('Invalid ticket record');
    }
    return actor;
  }
```

GETDEL reads and deletes in one server command, even across separate processes. Only one racing consumer receives the record. Parse and validate required stored fields; corrupted records fail closed after deletion. Undefined means absent/expired/used, with the same public denial. Do not replace GETDEL with separate GET and DEL calls: those allow two consumers to read before either deletes.

### close

```ts
/** No unconsumed ticket is acknowledged or refreshed during shutdown. */
  close(): void { this.client.disconnect(); }
```

Disconnect the adapter during shutdown; do not refresh or consume outstanding tickets. Unused keys expire by their own TTL.

### revocationLookup

```ts
/** Query only the Realtime-owned projection, never Identity's private tables. */
export function revocationLookup(pool: Pool): (sessionId: string) => Promise<boolean> {
  return async sessionId => {
    const result = await pool.query('SELECT 1 FROM realtime.revoked_sessions WHERE session_id=$1', [sessionId]);
    return result.rowCount !== 0;
  };
}
```

Return an async function that uses only Realtime storage. SQL $1 receives sessionId from a separate value array. The function reports whether a revocation row exists. A database error throws rather than pretending the session is active. This projection is asynchronously populated by A03; absence is not a synchronous proof from Identity.

### constructor

```ts
/** Keep business lifetime policy injectable while storage/revocation remain explicit dependencies. */
  constructor(
    private readonly storage: TicketStorage,
    private readonly revoked: (sessionId: string) => Promise<boolean>,
    private readonly lifetimeMs = 30_000,
  ) {
    if (!Number.isInteger(lifetimeMs) || lifetimeMs < 1000 || lifetimeMs > 60_000) {
      throw new Error('Invalid ticket lifetime');
    }
  }
```

ValkeyTickets validates rediss TLS, except an explicitly opted-in non-production loopback fixture. TLS certificate verification remains enabled; optional CA bytes extend trust. Lazy connection, disabled offline buffering, zero automatic retry and two-second command/connect bounds make failure visible to the application. Its error listener avoids leaking raw URLs. TicketService stores its injected storage/revocation checker and validates the proposed lifetime: default 30 seconds, permitted 1–60 seconds. The constructors open no database migration.

### active

```ts
/** Expiry and the known revocation projection are checked at each protected operation. */
  async active(actor: Actor): Promise<void> {
    if (actor.expiresAt <= Date.now() || await this.revoked(actor.sessionId)) {
      throw new RealtimeError(401, 'INVALID_SESSION');
    }
  }
```

First reject elapsed access expiry, then await the known revocation lookup. Throw the same INVALID_SESSION for either denial. This is used at issuance, ticket consumption and subscription. A valid signature does not replace expiry/revocation policy. Event lag remains an explicit limitation until coordinated live/provider integration.

### issue

```ts
/** Return the usable ticket once; expiration is capped by the original verified access token. */
  async issue(actor: Actor): Promise<{ ticket: string; expiresAt: string }> {
    await this.active(actor);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = Math.min(actor.expiresAt, Date.now() + this.lifetimeMs);
    if (!await this.storage.save(ticket, { ...actor, ticketExpiresAt: expiresAt })) {
      throw new RealtimeError(503, 'DEPENDENCY_UNAVAILABLE');
    }
    return { ticket, expiresAt: new Date(expiresAt).toISOString() };
  }
```

Check active before creating any credential. randomBytes generates 32 random bytes; base64url produces the 43-character opaque token accepted by consume. Math.min caps the 30-second ticket deadline at access expiry. Copy the actor while adding ticketExpiresAt; retain actor.expiresAt. Await confirmed storage before returning T and an ISO date. A failed write returns a safe dependency failure, never a fake successful ticket.

### consume

```ts
/** Consumption remains final even if the subsequent revocation check fails. */
  async consume(ticket: string): Promise<Actor> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw new RealtimeError(401, 'INVALID_TICKET');
    const actor = await this.storage.take(ticket);
    if (!actor || actor.ticketExpiresAt <= Date.now()) throw new RealtimeError(401, 'INVALID_TICKET');
    await this.active(actor);
    // Ticket expiry governs authentication only; authenticated sockets must retain access expiry.
    return actor;
  }
```

Reject malformed ticket format before storage. Await the single atomic take, reject missing or expired records, then check access expiry/revocation. A failed later check does not restore a consumed ticket. Return the actor with its original access deadline; the socket must not accidentally expire at the much shorter ticket deadline.

## services/realtime/src/admission.ts

This local fixed-window guard bounds both attempts and the bookkeeping map. It complements gateway-wide limits, not a distributed quota.

[Open actual source](../../../services/realtime/src/admission.ts).

### take

```ts
/** Expired entries are discarded; saturation rejects new keys instead of evicting live limits. */
  take(key: string, limit: number): void {
    const now = Date.now();
    for (const [id, value] of this.entries) if (value.until <= now) this.entries.delete(id);
    let value = this.entries.get(key);
    if (!value) {
      if (this.entries.size >= 4096) throw new RealtimeError(429, 'RATE_LIMITED');
      value = { count: 0, until: now + 60_000 };
      this.entries.set(key, value);
    }
    if (++value.count > limit) throw new RealtimeError(429, 'RATE_LIMITED');
  }
```

Remove expired windows using the current server clock. Reuse an existing count, or add a new key only below 4096 entries. Increment first; above the configured per-key limit throw RATE_LIMITED. A live limit is not evicted to admit another key. Routes use 120 attempts/minute per immediate-peer IP and 10 ticket issues/minute per actor. Behind APISIX request.ip is the immediate peer unless explicitly trusted forwarding is configured; do not blindly trust arbitrary X-Forwarded-For. Each replica has its own map, so deploy gateway-wide rate limits as well.

## Test, modify and explain back

The memory fixture tests service rules; it does not prove network atomicity. The real integration suite races eight consumers through Valkey and requires exactly one success. Tests cover expiry, newly known revocation, invalid claims and transport ambiguity. See the operations guide for runnable commands.

Exercise: explain why storing only ticketExpiresAt as actor.expiresAt would disconnect every socket after 30 seconds. Predict what happens when GETDEL succeeds but the following database query fails. Where would you change the 30-second default, and which tests must still cap it at access expiry? Interview question: why does a single-use credential need a shared atomic store rather than an in-memory Set on one replica?
