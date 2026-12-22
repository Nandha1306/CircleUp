# 04 · NA-A04 sockets, membership and startup: code plus logic

[Previous: Tickets and actor verification](03-tickets-code-and-logic.md) · [Index](README.md)

**Study goal:** Trace first-frame authentication, serialized operations, fresh membership decisions, cleanup and configured startup.

## Syntax before the state machine

A discriminated union is a list of object shapes with a distinguishing field, here type. After if (message.type === 'authenticate'), TypeScript knows ticket exists on that shape. A Set stores unique group IDs; a Map associates keys with values. A callback is a function passed to another operation for later use. socket.on('message', callback) registers a listener immediately; it does not wait for a message. Timer callbacks run later unless clearTimeout cancels them.

The Promise chain is an ordered work queue: chain.then(handle) runs after the previous task, catch handles failures, and finally decrements the queued count. Without that order, two async frame handlers could both observe unauthenticated state. Bound the queue too: serial processing alone does not bound memory. A close/error handler is needed because HTTP's error handler cannot handle later WebSocket frame errors.

Authentication means identifying U1/S1 from a consumed ticket. Authorization means deciding whether U1 may subscribe to G1 now. A successful socket authentication grants no group membership. Never read userId from a client frame; reject that extra field.

## services/realtime/src/socket.ts

Frame size is capped at 4096 bytes and compression is disabled by the Fastify plugin. Each connection owns state; no client chooses its actor.

[Open actual source](../../../services/realtime/src/socket.ts).

### Data shapes

```ts
type Frame = { type: 'authenticate'; ticket: string } |
  { type: 'subscribe'; groupId: string; cursor?: string } |
  { type: 'unsubscribe'; groupId: string };
```

An interface describes required properties during TypeScript checking. It does not validate incoming JSON or create a database table. A literal union permits only listed names in checked code; runtime validation still matters. The types here keep provider boundaries explicit.

### frame

```ts
/** Validate exact wire shapes before a frame can mutate connection state. */
export function frame(body: string): Frame {
  let value;
  try { value = JSON.parse(body); } catch { throw new RealtimeError(400, 'INVALID_FRAME'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RealtimeError(400, 'INVALID_FRAME');
  const allowed = value.type === 'authenticate' ? ['type', 'ticket'] : ['type', 'groupId', 'cursor'];
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new RealtimeError(400, 'INVALID_FRAME');
  if (value.type === 'authenticate' && typeof value.ticket === 'string' && value.ticket.length === 43) return value;
  if (['subscribe', 'unsubscribe'].includes(value.type) && typeof value.groupId === 'string' && uuid.test(value.groupId)) {
    value.groupId = value.groupId.toLowerCase();
    if (value.type === 'unsubscribe' && value.cursor !== undefined) throw new RealtimeError(400, 'INVALID_FRAME');
    if (value.cursor !== undefined && (typeof value.cursor !== 'string' || value.cursor.length > 120 ||
        !parseCursor(value.cursor) && !/^\d{1,20}-\d{1,20}$/.test(value.cursor))) {
      throw new RealtimeError(400, 'INVALID_FRAME');
    }
    return value;
  }
  throw new RealtimeError(400, 'INVALID_FRAME');
}
```

Parse JSON inside a safe catch. Reject null, arrays and unknown object fields. Validate the distinguishing type, UUID group ID and optional bounded stream cursor syntax. Unsubscribe cannot carry a cursor. Return a checked Frame only after these runtime checks; TypeScript types alone cannot inspect submitted bytes.

### constructor

```ts
/** Register listeners immediately and start the deadline before awaiting external providers. */
  constructor(
    private readonly socket: WebSocket,
    private readonly tickets: TicketService,
    private readonly membership: MembershipProvider,
    private readonly finished: () => void,
    handshakeMs = 5000,
    private readonly replay?: ReplayStore,
    private readonly pollMs = 1000,
  ) {
    this.timer = setTimeout(() => this.fail('AUTHENTICATION_TIMEOUT', 1008), handshakeMs);
    // Install listeners synchronously, before ticket/storage awaits can lose a frame.
    socket.on('message', (data, binary) => this.enqueue(data, binary));
    socket.once('close', () => this.cleanup());
    socket.once('error', () => this.cleanup());
    this.heartbeat = setInterval(() => {
      if (this.actor) this.send({ type: 'heartbeat' });
    }, 10_000);
    this.heartbeat.unref();
    if (replay) this.schedule();
  }
```

Remember socket, ticket service, membership provider and cleanup callback. Start the normal five-second timer; tests inject 200 ms for a quick deadline case. Attach message/close/error listeners synchronously before any asynchronous storage work. The first frame must authenticate. The closure finished removes this connection from the route-owned Set.

### enqueue

```ts
/** Reject overload rather than retaining an unbounded backlog of asynchronous RPCs. */
  private enqueue(data: RawData, binary: boolean): void {
    if (this.closed) return;
    if (binary || Buffer.byteLength(data.toString()) > 4096 || this.queued >= 8) {
      this.fail('INVALID_FRAME', 1008);
      return;
    }
    this.queued++;
    this.chain = this.chain.then(async () => {
      if (!this.closed) await this.handle(frame(data.toString()));
    }).catch(error => {
      const code = error instanceof RealtimeError ? error.code : 'DEPENDENCY_UNAVAILABLE';
      this.fail(code, code === 'DEPENDENCY_UNAVAILABLE' ? 1011 : 1008);
    }).finally(() => { this.queued--; });
  }
```

Ignore closed connections. Deny binary, oversized or excess queued frames before adding asynchronous work. Increment queued, append work to the existing Promise chain and run handle only while open. Catch converts all provider errors to safe codes and closes; finally decreases the queue even on rejection. At most eight pending/running messages are retained. Fastify/ws also rejects an oversized wire frame before application parsing.

### handle

```ts
/** Authenticate once, then authorize every subscription/replay request with a fresh RPC. */
  private async handle(message: Frame): Promise<void> {
    if (!this.actor) {
      if (message.type !== 'authenticate') throw new RealtimeError(401, 'AUTHENTICATION_REQUIRED');
      const actor = await this.tickets.consume(message.ticket);
      if (this.closed) return;
      this.actor = actor;
      clearTimeout(this.timer);
      this.expiryTimer = setTimeout(() => this.fail('INVALID_SESSION', 1008), Math.max(1, actor.expiresAt - Date.now()));
      this.send({ type: 'authenticated' });
      return;
    }
    if (message.type === 'authenticate') throw new RealtimeError(400, 'ALREADY_AUTHENTICATED');
    if (message.type === 'unsubscribe') {
      this.subscriptions.delete(message.groupId);
      this.bookmarks.delete(message.groupId);
      this.send({ type: 'unsubscribed', groupId: message.groupId });
      return;
    }
    await this.tickets.active(this.actor);
    const decision = await this.membership.check(message.groupId, this.actor.userId);
    if (this.closed) return;
    if (decision.active !== true || ![1, 2].includes(decision.role) || decision.groupFeaturesAvailable !== true ||
        !/^\d+$/.test(String(decision.revision))) {
      throw new RealtimeError(403, 'SUBSCRIPTION_DENIED');
    }
    if (this.subscriptions.size >= 32 && !this.subscriptions.has(message.groupId)) {
      throw new RealtimeError(429, 'SUBSCRIPTION_LIMIT');
    }
    this.subscriptions.add(message.groupId);
    this.send({ type: 'subscribed', groupId: message.groupId, revision: String(decision.revision) });
    if (this.replay) {
      this.bookmarks.set(message.groupId, { cursor: message.cursor, catchup: 0, ready: false });
      await this.deliver(message.groupId);
    } else if (message.cursor !== undefined) {
      // A05 supplies history; this explicit outcome never pretends a cursor was replayed.
      this.send({ type: 'resync_required', groupId: message.groupId, code: 'REPLAY_UNAVAILABLE' });
    }
  }
```

Before actor exists, require authenticate and await atomic ticket consumption. Check closed again after await so a timed-out socket cannot become authenticated later. Bind actor once, cancel handshake timeout and start access-expiry timeout. Later authentication is denied. Unsubscribe removes state idempotently. Subscribe first checks current session expiry/known revocation, then calls Groups for this bound user. Check closed after the RPC too. Require active, member/owner role, feature availability and a revision; failure grants no subscription. Cap groups at 32, then record group and send subscribed. With a replay store, A05 now reads authorized retained pages and sends event/resync/ready frames. Injected A04 fixtures without a store still return REPLAY_UNAVAILABLE. Continue to lesson 06 for the new delivery loop.

### send

```ts
/** Bound outgoing buffering before handing a frame to the socket library. */
  private send(value: object): void {
    if (this.closed || this.socket.readyState !== 1) return;
    if (this.socket.bufferedAmount > 65_536) {
      this.socket.terminate();
      this.cleanup();
      return;
    }
    this.socket.send(JSON.stringify(value));
  }
```

Never send on closed/non-open sockets. If buffered output exceeds 64 KiB terminate and clean up instead of retaining more output. Otherwise serialize only the selected response object. No actor, token, raw provider error or stored ticket record is returned.

### fail

```ts
/** Safe coded errors are followed by immediate termination to bound closing resources. */
  private fail(code: string, closeCode: number): void {
    if (this.closed) return;
    this.send({ type: 'error', code });
    this.socket.close(closeCode, code);
    this.socket.terminate();
    this.cleanup();
  }
```

Send a coded error when possible, initiate close and terminate immediately to bound closing resources. Cleanup runs once. Because immediate termination is intentional, a peer may observe abnormal close rather than receiving the requested close code/error frame; clients must handle close itself as failure. Error-frame delivery is best effort, never an acknowledgement guarantee.

### cleanup

```ts
/** Run once on any exit, including shutdown while a provider request is in flight. */
  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.expiryTimer);
    clearTimeout(this.pollTimer);
    clearInterval(this.heartbeat);
    this.bookmarks.clear();
    this.subscriptions.clear();
    this.finished();
  }
```

The closed flag makes cleanup idempotent. Cancel both handshake and access-expiry timers, clear subscriptions and notify the route registry. Any already-running RPC may finish within its deadline, but subsequent closed checks prevent it from granting access.

### close

```ts
/** Stop accepting work and free local state when Fastify shuts down. */
  close(): void {
    this.socket.terminate();
    this.cleanup();
  }
```

Service shutdown terminates the socket and invokes the same cleanup path; it never waits for the access lifetime or leaves timers keeping the process alive.

## services/realtime/src/membership.ts

The private proto is the shared contract. Membership is an authorization response, not caller-supplied profile data.

[Open actual source](../../../services/realtime/src/membership.ts).

### Data shapes

```ts
export interface Membership {
  active: boolean;
  role: number;
  revision: string;
  groupFeaturesAvailable: boolean;
}
```

```ts
/** Every request uses server-bound actor context and a fresh 1.2-second decision deadline. */
  async check(groupId: string, userId: string): Promise<Membership> {
    return await new Promise<Membership>((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.definition.path,
        this.definition.requestSerialize,
        this.definition.responseDeserialize,
        { groupId, userId },
        { deadline: Date.now() + 1200 },
        (error, value) => {
          if (error) {
            const denied = [grpc.status.NOT_FOUND, grpc.status.PERMISSION_DENIED].includes(error.code);
            reject(new RealtimeError(denied ? 403 : 503, denied ? 'SUBSCRIPTION_DENIED' : 'DEPENDENCY_UNAVAILABLE'));
          } else resolve(value as Membership);
        },
      );
    });
  }
```

An interface describes required properties during TypeScript checking. It does not validate incoming JSON or create a database table. A literal union permits only listed names in checked code; runtime validation still matters. The types here keep provider boundaries explicit.

### constructor

```ts
/** Load shared RPC serialization and retain one bounded-deadline client channel. */
  constructor(target: string, credentials: grpc.ChannelCredentials) {
    const service = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.MembershipService'
    ] as grpc.ServiceDefinition;
    this.definition = service.CheckMembership;
    this.client = new grpc.Client(target, credentials);
  }
```

Load the existing MembershipService definition from the packaged proto. Capture CheckMembership serializers/path and create a gRPC client using explicitly supplied credentials. Tests supply an actual local gRPC server, but its membership decisions remain fixtures.

### configured

```ts
/** Production requires mutual TLS; insecure fixtures are restricted to loopback. */
  static configured(): MembershipClient {
    const target = process.env.REALTIME_MEMBERSHIP_TARGET ?? '';
    const local = process.env.REALTIME_LOCAL_FIXTURE === '1' && process.env.NODE_ENV !== 'production' &&
      /^(127\.0\.0\.1|localhost):\d+$/.test(target);
    const credentials = local ? grpc.credentials.createInsecure() : grpc.credentials.createSsl(
      readFileSync(process.env.REALTIME_RPC_CA_FILE ?? '/run/tls/ca.pem'),
      readFileSync(process.env.REALTIME_RPC_KEY_FILE ?? '/run/tls/key.pem'),
      readFileSync(process.env.REALTIME_RPC_CERT_FILE ?? '/run/tls/cert.pem'),
    );
    if (!target) throw new Error('Membership target missing');
    return new MembershipClient(target, credentials);
  }
```

Read the target from configuration. Only explicit non-production loopback fixtures may use insecure transport. Otherwise load CA, client private key and certificate for mutual TLS. Fail on missing target/files instead of silently downgrading. Production Groups provider identity/policy invalidation integration and deployment TLS verification remain A06 work.

### ready

```ts
/** Connectivity is bounded and separate from any user's authorization decision. */
  async ready(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.client.waitForReady(Date.now() + 1200, error => error ? reject(error) : resolve());
    });
  }
```

waitForReady establishes channel connectivity with a 1.2-second deadline. This does not prove any user is authorized, nor does it assert all event lag is zero. Resolve success or propagate failure to readiness/startup.

### check

```ts
/** Every request uses server-bound actor context and a fresh 1.2-second decision deadline. */
  async check(groupId: string, userId: string): Promise<Membership> {
    return await new Promise<Membership>((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.definition.path,
        this.definition.requestSerialize,
        this.definition.responseDeserialize,
        { groupId, userId },
        { deadline: Date.now() + 1200 },
        (error, value) => {
          if (error) {
            const denied = [grpc.status.NOT_FOUND, grpc.status.PERMISSION_DENIED].includes(error.code);
            reject(new RealtimeError(denied ? 403 : 503, denied ? 'SUBSCRIPTION_DENIED' : 'DEPENDENCY_UNAVAILABLE'));
          } else resolve(value as Membership);
        },
      );
    });
  }
```

Make the existing unary RPC with groupId and the server-bound userId. The 1.2-second deadline limits how long one frame occupies the serialized queue. NOT_FOUND/PERMISSION_DENIED map to a safe subscription denial; timeout/transport/server failures map to dependency unavailable. A successful value is still checked by the socket before granting membership. No stale cached success substitutes for a fresh decision.

### close

```ts
/** Release the channel during service shutdown. */
  close(): void { this.client.close(); }
```

Close the gRPC channel when Fastify closes. This is separate from terminating sockets and ending the PostgreSQL pool.

## services/realtime/src/routes.ts

Fastify translates HTTP and WebSocket transport into service calls. The configured application has real dependency readiness; legacy shared probes remain explicitly unconfigured.

[Open actual source](../../../services/realtime/src/routes.ts).

### Data shapes

```ts
export interface RealtimeDependencies {
  verifier: ActorVerifier;
  tickets: TicketService;
  membership: MembershipProvider;
  webOrigin: string;
  ready(): Promise<void>;
  close(): Promise<void>;
  handshakeMs?: number;
  replay?: ReplayStore;
  pollMs?: number;
}
```

An interface describes required properties during TypeScript checking. It does not validate incoming JSON or create a database table. A literal union permits only listed names in checked code; runtime validation still matters. The types here keep provider boundaries explicit.

### register

```ts
/** Configure providers explicitly; unconfigured shared probes expose no credential endpoints. */
export function register(app: FastifyInstance, dependencies?: RealtimeDependencies): void {
  if (!dependencies) return;
  const connections = new Set<SocketConnection>();
  const admission = new Admission();
  app.setErrorHandler((error, request, reply) => {
    const invalid = error instanceof Error && ('validation' in error ||
      'statusCode' in error && [400, 413, 415].includes(Number(error.statusCode)));
    const status = error instanceof RealtimeError ? error.status : invalid ? 400 : 503;
    const code = error instanceof RealtimeError ? error.code : status === 400 ? 'INVALID_REQUEST' : 'DEPENDENCY_UNAVAILABLE';
    reply.code(status).type('application/problem+json').send({
      type: `urn:circleup:error:${status}`, title: code, status, code, requestId: request.id,
    });
  });
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/v1/realtime/')) admission.take(`ip:${request.ip}`, 120);
    if (request.headers.origin === dependencies.webOrigin) {
      reply.header('Access-Control-Allow-Origin', dependencies.webOrigin).header('Vary', 'Origin');
    }
  });
  app.options('/v1/realtime/tickets', async (request, reply) => {
    if (request.headers.origin !== dependencies.webOrigin) throw new RealtimeError(403, 'INVALID_CLIENT_CONTEXT');
    return reply.header('Access-Control-Allow-Methods', 'POST')
      .header('Access-Control-Allow-Headers', 'Authorization, X-CircleUp-Client, Content-Type').code(204).send();
  });
  app.post('/v1/realtime/tickets', { bodyLimit: 256 }, async (request, reply) => {
    if (request.body !== undefined || Object.keys(request.query as object).length) {
      throw new RealtimeError(400, 'INVALID_REQUEST');
    }
    const actor = await dependencies.verifier.verify(ticketCredential(request, dependencies.webOrigin));
    admission.take(`actor:${actor.userId}`, 10);
    const result = await dependencies.tickets.issue(actor);
    return reply.code(201).header('Cache-Control', 'no-store').header('Pragma', 'no-cache').send(result);
  });
  // Register the plugin before its routes; message listeners attach before asynchronous work.
  app.register(async scope => {
    await scope.register(websocket, { options: { maxPayload: 4096, perMessageDeflate: false } });
    scope.get('/v1/realtime/socket', {
      websocket: true,
      preValidation: async request => {
        if (Object.keys(request.query as object).length ||
            request.headers.origin && request.headers.origin !== dependencies.webOrigin) {
          throw new RealtimeError(403, 'INVALID_CLIENT_CONTEXT');
        }
        if (connections.size >= 256) throw new RealtimeError(429, 'CONNECTION_LIMIT');
      },
    }, socket => {
      const connection = new SocketConnection(socket, dependencies.tickets, dependencies.membership,
        () => connections.delete(connection), dependencies.handshakeMs, dependencies.replay, dependencies.pollMs);
      connections.add(connection);
    });
  });
  app.addHook('preClose', async () => {
    for (const connection of connections) connection.close();
  });
  app.addHook('onClose', async () => dependencies.close());
}
```

If dependencies are absent, register no credential routes. With providers, create a local connection registry and bounded admission guard. setErrorHandler converts HTTP exceptions to application/problem+json; provider details never reach clients. onRequest enforces local admission and exact-origin CORS headers. OPTIONS permits only the configured browser origin; credentials are not enabled. POST rejects body/query, extracts/verifies Bearer identity, applies actor admission, issues the ticket and returns 201/no-store. The scoped websocket plugin registers BEFORE the socket route. Its preValidation rejects queries/untrusted Origins and caps 256 active connections. Instantiate SocketConnection synchronously so message listeners exist immediately. preClose closes all connections before Fastify waits for sockets; onClose releases external providers. The route function is long because it shows registration/lifecycle together; business rules remain in dedicated services.

## services/realtime/src/bootstrap.ts

Startup is dependency composition: build objects and pass them to the application. It does not migrate or rewrite the developer environment.

[Open actual source](../../../services/realtime/src/bootstrap.ts).

### configuredDependencies

```ts
/** Compose public-key verification and service-owned providers without implicit migration. */
export async function configuredDependencies(): Promise<RealtimeDependencies> {
  const webOrigin = new URL(process.env.REALTIME_WEB_ORIGIN ?? '').origin;
  if (!webOrigin.startsWith('https://')) throw new Error('HTTPS browser origin required');
  const publicKey = await importSPKI(readFileSync(process.env.REALTIME_PUBLIC_KEY_FILE ?? '', 'utf8'), 'ES256');
  const verifier = new PublicActorVerifier({
    publicKey,
    issuer: process.env.REALTIME_TOKEN_ISSUER ?? '',
    audience: process.env.REALTIME_TOKEN_AUDIENCE ?? '',
    keyId: process.env.REALTIME_TOKEN_KEY_ID ?? '',
  });
  const pool = realtimePool();
  pool.on('error', () => console.error('Realtime database unavailable'));
  let storage: ValkeyTickets | undefined;
  let membership: MembershipClient | undefined;
  let replay: ValkeyReplay | undefined;
  try {
    storage = new ValkeyTickets(process.env.REALTIME_TICKETS_URL ?? '');
    membership = MembershipClient.configured();
    replay = new ValkeyReplay(process.env.REALTIME_REPLAY_URL ?? process.env.REALTIME_TICKETS_URL ?? '');
    const tickets = new TicketService(storage, revocationLookup(pool));
    const ticketStorage = storage;
    const membershipProvider = membership;
    const replayStore = replay;
    return {
      verifier, tickets, membership, webOrigin, replay,
      ready: async () => {
        await ticketStorage.ready();
        await replayStore.ready();
        await pool.query('SELECT session_id FROM realtime.revoked_sessions LIMIT 0');
        await membershipProvider.ready();
      },
      close: async () => {
        ticketStorage.close();
        replayStore.close();
        membershipProvider.close();
        await pool.end();
      },
    };
  } catch (error) {
    storage?.close();
    membership?.close();
    replay?.close();
    await pool.end();
    throw error;
  }
}
```

Validate an HTTPS browser origin, import the existing Identity public SPKI file and supply trusted token labels. Create only Realtime pool, dedicated ticket adapter and Groups client. The returned ready callback probes tickets, the existing revoked_sessions table and RPC channel. The close callback releases all three providers. If construction fails midway, optional chaining closes only resources that exist, then closes the pool and rethrows a safe outer startup failure. No Identity private signing key is used.

## services/realtime/src/app.ts

A Realtime-specific factory avoids changing other services merely to add dependency-aware readiness.

[Open actual source](../../../services/realtime/src/app.ts).

### createRealtime

```ts
/** Keep provider readiness local to Realtime instead of altering every shared service probe. */
export function createRealtime(dependencies: RealtimeDependencies, local = false) {
  if (local && process.env.NODE_ENV === 'production') throw new Error('Local mode denied');
  const app = Fastify({
    bodyLimit: 4096,
    logger: false,
    ...(local ? {} : { https: {
      key: readFileSync('/run/tls/key.pem'),
      cert: readFileSync('/run/tls/cert.pem'),
      ca: readFileSync('/run/tls/ca.pem'),
      requestCert: true,
      rejectUnauthorized: true,
    } }),
  });
  app.get('/healthz', async () => ({ service: 'realtime', status: 'ok' }));
  app.get('/readyz', async (_request, reply) => {
    try {
      await dependencies.ready();
      return { service: 'realtime', status: 'ready' };
    } catch {
      return reply.code(503).send({ service: 'realtime', status: 'unavailable' });
    }
  });
  register(app, dependencies);
  return app;
}
```

Reject plaintext local mode in production. Build Fastify with request logging disabled entirely, bounded bodies and existing private HTTPS/mTLS file conventions outside local mode. /healthz means this process responds; /readyz awaits configured providers and returns 503 if any are unavailable. Readiness says dependencies are reachable, not that revocation propagation is caught up. Register the feature and return the app so tests can listen on an ephemeral port and close it.

## services/realtime/src/server.ts

This entry point is bundled into server.mjs; publisher/consumer workers retain their own commands.

[Open actual source](../../../services/realtime/src/server.ts).

### main

```ts
/** Run HTTP/socket separately from event workers and one-off migrations. */
async function main(): Promise<void> {
  const dependencies = await configuredDependencies();
  let app;
  try {
    await dependencies.ready();
    const local = process.env.CIRCLEUP_LOCAL === '1';
    app = createRealtime(dependencies, local);
    await app.listen({ port: 8104, host: local ? '127.0.0.1' : '0.0.0.0' });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void app!.close());
    console.log('Realtime listening on port 8104');
  } catch (error) {
    if (app) await app.close();
    else await dependencies.close();
    throw error;
  }
}
```

Await configured dependencies and their readiness before listening on 8104. Explicit local mode binds loopback; normal mode uses private TLS and binds the service interface. Signal handlers close Fastify, triggering socket/provider cleanup. If startup fails after creating an app, close it; otherwise release dependencies directly. The final catch prints only a safe configuration message and sets a nonzero exit code. A URL/file error is never printed with credentials.

## End-to-end trace

Send authenticate(T), then subscribe(G1) rapidly. The first task awaits GETDEL and revocation before binding U1/S1. The second task only begins afterward and passes U1—not an input userId—to Groups. If Groups says outsider, no Set entry and no replay response is created. If the socket closes while Groups is responding, the closed check prevents a late grant. A03 event consumption persists revoked S1; the next subscription fails. A06 now checks passive sockets on every polling pass, including connections without replay or subscriptions. See [live revocation and TLS](11-live-revocation-and-tls.md) for timing and remaining scope.

## Commands, tests and changes

Read [the operational README](../../../services/realtime/README.md) for exact configuration/run/test commands and expected frames. Tests use actual Valkey, PostgreSQL, sockets and a gRPC membership fixture. The fixture is not proof of deployed Groups TLS interoperability. Full pnpm check intentionally skips opt-in integration cases; CI event-delivery explicitly runs this suite. Public gateway/WSS deployment is not verified by direct loopback tests.

Exercise: move subscription insertion above the membership await on paper; describe the unauthorized state it creates. Explain why cleanup checks closed again after an RPC. To add A05 replay, place history access after the same fresh membership gate and define cursor expiry rather than returning invented events. Interview question: why can HTTP authentication alone not authorize every later group subscription?


## A05 extension

Public and upstream paths now agree on /v1/realtime/tickets and /v1/realtime/socket. Cursors are group/generation/sequence bookmarks; old bare IDs trigger snapshot recovery. Configured startup creates a replay cache and readiness checks it. The new schedule/deliver methods reauthorize every batch and tail the same ordered log for replay/live delivery. Continue to [server replay code and logic](06-replay-server-code-and-logic.md) and [shared client code](07-reconnect-client-code-and-logic.md). Production producer publishing and real-user screen integration remain distinct dependencies.
