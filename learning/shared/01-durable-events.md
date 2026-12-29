# 01 · Durable events: contract, stream transport and worker lifecycle

[Shared index](README.md) · [Identity producer](../services/identity/12-outbox-code-and-logic.md) · [Realtime consumer](../services/realtime/01-revocation-consumer.md)

A database transaction cannot atomically commit a Valkey write too. We therefore persist an outbox, deliver at least once and make the consumer database effect duplicate-safe. A business event UUID is not a Valkey entry ID: publishing the same event twice can yield two entry IDs. The original UUID remains unchanged.

Language reminder: interfaces only describe shapes; async methods return Promises; await waits within this flow; callbacks supply another operation. See [TypeScript basics](../services/identity/00-reading-typescript.md). These are language tools; the commit/ACK order below is our business reliability rule.

## Read the syntax before the code

- `private readonly pool: Pool` in a constructor creates and stores a class property. Expanded: declare `private readonly pool: Pool;`, receive `pool: Pool` and assign `this.pool = pool`. readonly prevents replacing the property; it does not make the database immutable.
- `async` returns a Promise, a value available later. `await` waits for that operation in this function. `Promise<void>` means it completes without returning application data; failures still throw.
- `type: 'account.revoked'` is a literal type: only that exact string is allowed at compile time. An interface disappears at runtime, so Ajv must still validate incoming JSON.
- `as RevocationEvent` is a TypeScript assertion, not a validation step. The preceding validator supplies the actual runtime check.
- `afterCommit?: (...) => Promise<void>` is an optional callback parameter. `await afterCommit?.(entry)` means: if the callback exists, call and await it. Production does not pass fault-injection callbacks.
- `...object` copies properties into another object. The conditional TLS spread adds TLS options only for rediss. `condition ? first : second` chooses one value. `value ?? fallback` uses the fallback only for null/undefined, not for 0 or false.
- Destructuring `([id, fields])` gives names to array positions. Optional chaining `result?.[0]` safely handles a missing result. Neither checks the business meaning of an event.

Language syntax expresses operations; Valkey supplies stream commands; our application decides commit order, retry limits and session scope.

## packages/events/contract.ts

The existing docs v2 schema is authoritative. Ajv compiles it once at module load with standard format validation. Realtime's worker acts only on session revocations. Every other Identity event type needs an explicit decision there: `policy.changed` and `member.became_adult` are checked and skipped.

[Open source](../../packages/events/contract.ts).

### revocationEvent

```ts
/** Validate the existing envelope and session-scoped meaning without returning private payloads in errors. */
export function revocationEvent(value: unknown): RevocationEvent {
  if (!validate(value)) throw new Error('INVALID_EVENT');
  const event = value as RevocationEvent;
  if (event.type !== 'account.revoked' || event.source !== 'identity' ||
      event.subject !== event.data.userId || event.requestId.length > 200 ||
      Buffer.byteLength(JSON.stringify(value)) > 16_384) {
    throw new Error('INVALID_EVENT');
  }
  return event;
}
```

Run schema validation first, then check expected type/source, subject matching userId, request-ID length and serialized size. The cast supplies a TypeScript shape only after runtime checks. Throw a fixed error category rather than returning raw submitted data. data.sessionId means ONE login family, not every device. There is no DOB, token or email field. Keeping the schema JSON in both images is necessary because the validator reads it at startup.

## packages/events/stream.ts

Default constructor values retain identity.events and realtime-revocations-v1 for A03. A05 can pass an owner stream and logical group explicitly; dead-letter names derive from that stream. See [actual producer delivery](../services/realtime/09-producers-and-member-access.md). StreamEntry contains the transport entry ID and serialized event body. ioredis supplies the established protocol client; application code does not implement a network protocol.

[Open source](../../packages/events/stream.ts).

### constructor

```ts
/** TLS is mandatory outside explicitly opted-in loopback fixtures; raw errors are never logged. */
  constructor(url: string, private readonly streamName = identityStream, private readonly groupName = revocationGroup) {
    const address = new URL(url);
    const fixture = process.env.EVENTS_LOCAL_FIXTURE === '1' && process.env.NODE_ENV !== 'production' &&
      ['127.0.0.1', 'localhost'].includes(address.hostname);
    if (address.protocol !== 'rediss:' && !(fixture && address.protocol === 'redis:')) {
      throw new Error('Event transport requires TLS or an explicit non-production loopback fixture');
    }
    const tls = valkeyTlsOptions(address.protocol, address.hostname, {
      caFile: process.env.EVENTS_CA_FILE,
      certFile: process.env.EVENTS_VALKEY_CERT_FILE,
      keyFile: process.env.EVENTS_VALKEY_KEY_FILE,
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
    // Workers report a safe category, never raw connection errors containing credential context.
    this.client.on('error', () => {});
  }
```

`valkeyTlsOptions` ([valkey-tls.ts](../../packages/events/valkey-tls.ts)) builds the TLS settings. A CA file lets us verify the server. Mutual TLS (mTLS) also makes us prove who we are, using `EVENTS_VALKEY_CERT_FILE` and `EVENTS_VALKEY_KEY_FILE`. Set both or neither: half an identity, or a certificate on a non-TLS address, stops startup. It returns `undefined` for the local `redis://` fixture.

[The TLS configuration tests](../../tests/valkey-tls.test.ts) check CA-only TLS,
a complete client identity, incomplete pairs and rejection of an identity on a
plaintext address. They read fixture bytes and inspect the returned options;
they do not establish a connection or prove that a deployment's PEM files are
valid. Verify the handshake against your configured Valkey before deployment.

Parse the configured URL. Require rediss TLS except for explicitly enabled non-production loopback fixtures. enableOfflineQueue=false prevents hidden accumulation; zero automatic retries and two-second connection/command bounds leave retry scheduling under worker control. Custom CA settings retain hostname/certificate validation. The error listener suppresses raw connection errors; the worker logs only a safe category. URL credentials must remain in ignored configuration.

### ready

```ts
async read(consumer: string): Promise<StreamEntry[]> {
    const result = await this.client.call('XREADGROUP', 'GROUP', this.groupName, consumer,
      'COUNT', 20, 'STREAMS', this.streamName, '>') as [string, [string, string[]][]][] | null;
    return this.entries(result?.[0]?.[1] ?? []);
  }
```

Connect explicitly when the client has not started or ended after an outage, then PING. A failed PING reaches worker retry behavior. A configured URL is not proof the transport is ready.

### publish

```ts
async publish(body: string): Promise<string> {
    return await this.client.xadd(this.streamName, '*', 'event', body) as string;
  }
```

XADD appends the persisted body under the event field. Its returned stream ID belongs to this publication; it does not replace the business UUID inside the JSON. The publisher waits for confirmation before marking its outbox row published.

### group

```ts
async group(): Promise<void> {
    try {
      await this.client.xgroup('CREATE', this.streamName, this.groupName, '0', 'MKSTREAM');
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('BUSYGROUP')) throw error;
    }
  }
```

Create the group at cursor 0 with MKSTREAM so retained earlier revocations can populate a new projection. BUSYGROUP means it already exists; do not reset its cursor. Other errors propagate. Starting with latest-only would skip older retained revocations.

### entries

```ts
/** Parse bounded stream fields, treating an absent payload as an invalid event for quarantine. */
  private entries(rows: [string, string[]][]): StreamEntry[] {
    return rows.map(([id, fields]) => {
      const index = fields.indexOf('event');
      return { id, body: index < 0 ? '' : fields[index + 1] ?? '' };
    });
  }
```

Map protocol tuples into named objects. fields alternates keys/values; indexOf locates the event field and the following element is its body. A missing field becomes empty text, then fails normal event validation instead of being silently accepted.

### read

```ts
/** Read new entries without BLOCK; the worker's abortable idle wait controls polling. */
  async read(consumer: string): Promise<StreamEntry[]> {
    const result = await this.client.call('XREADGROUP', 'GROUP', revocationGroup, consumer,
      'COUNT', 20, 'STREAMS', identityStream, '>') as [string, [string, string[]][]][] | null;
    return this.entries(result?.[0]?.[1] ?? []);
  }
```

XREADGROUP requests at most 20 entries never delivered to this group, using >. This version deliberately does not BLOCK, so the same connection can ACK/control work without starvation. The outer worker waits between passes. Type assertions describe the known library protocol shape, not trusted business payloads.

### recover

```ts
async recover(consumer: string, cursor: string, idleMs: number) {
    const result = await this.client.call('XAUTOCLAIM', this.streamName, this.groupName,
      consumer, idleMs, cursor, 'COUNT', 20) as [string, [string, string[]][], string[]];
    return { cursor: result[0], entries: this.entries(result[1]) };
  }
```

XAUTOCLAIM transfers idle pending entries to this worker. Return the next scan cursor and mapped entries; the consumer stores that cursor for its next pass. Idle threshold normally 30 seconds avoids reclaiming ordinarily quick work. Tests use zero to make crash recovery deterministic. Reclaiming is not proof the old worker is dead; durable receipts still guard overlap.

### ack

```ts
async ack(id: string): Promise<void> {
    await this.client.xack(this.streamName, this.groupName, id);
  }
```

XACK means this GROUP is finished with this transport entry. It is called after a business commit or confirmed dead-letter append. It is not a database commit, and does not delete the stream event for other consumers.

### deadLetter

```ts
async deadLetter(entry: StreamEntry): Promise<void> {
    if (Buffer.byteLength(entry.body) > 16_384) {
      // Keep the original pending instead of losing an oversized body through truncation.
      throw new Error('OVERSIZED_EVENT_REQUIRES_OPERATOR');
    }
    await this.client.xadd(`${this.streamName}.dead-letter`, '*', 'originalEntryId', entry.id,
      'consumer', this.groupName, 'reason', 'PROCESSING_EXHAUSTED', 'event', entry.body);
  }
```

Reject oversized bodies without truncating and losing them: those originals remain pending for operator action. For bounded failed messages, append original entry ID, consumer, safe reason and original body before ACKing the original. A crash between append/ACK may duplicate a dead letter. Restrict access because invalid raw payloads are untrusted and could contain submitted sensitive data; never print their body in logs.

### close

```ts
/** Destroy the bounded connection on shutdown; unacknowledged entries stay recoverable. */
  close(): void { this.client.disconnect(); }
```

Disconnect on shutdown. Pending ownership remains in Valkey and can be recovered by another instance. This does not delete stream data or erase receipts.

## packages/events/worker.ts

The worker is a separate process from HTTP. It uses bounded non-blocking passes with an abortable 500 ms idle wait. Health/processed logs contain no event bodies and are emitted only on transitions or useful work, avoiding idle log spam.

[Open source](../../packages/events/worker.ts).

### workerName

```ts
/** Give each process distinct pending ownership while logical receipt/group names stay fixed. */
export function workerName(): string {
  return `${hostname()}-${process.pid}-${randomUUID()}`;
}
```

Hostname, process ID and random UUID distinguish worker instances. This is NOT the logical consumer/group name used in receipts. A restarted process gets a new instance name but uses the same durable receipt identity.

### runWorker

```ts
/** Bound idle/retry waits and stop immediately on signals; never log raw event or connection data. */
export async function runWorker(
  initialize: () => Promise<void>,
  tick: () => Promise<number>,
  close: () => Promise<void>,
): Promise<void> {
  const stop = new AbortController();
  const shutdown = () => stop.abort();
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  let lastStatus = '';
  try {
    while (!stop.signal.aborted) {
      try {
        await initialize();
        const processed = await tick();
        if (lastStatus !== 'healthy' || processed > 0) console.log(JSON.stringify({ status: 'healthy', processed }));
        lastStatus = 'healthy';
      } catch {
        if (lastStatus !== 'retrying') console.error(JSON.stringify({ status: 'retrying', code: 'EVENT_WORKER_UNAVAILABLE' }));
        lastStatus = 'retrying';
      }
      await delay(500, undefined, { signal: stop.signal }).catch(() => {});
    }
  } finally {
    process.removeListener('SIGINT', shutdown);
    process.removeListener('SIGTERM', shutdown);
    await close();
  }
}
```

Register SIGINT/SIGTERM handlers that abort the next wait. Each pass runs initialize so storage/broker recovery is noticed, then tick. Safe failures change status to retrying instead of dropping messages or exiting HTTP. The abortable timer avoids busy polling. finally removes signal listeners and closes transport/pool. In-flight commands are bounded by their own network/database limits; shutdown waits for the current pass rather than ACKing unfinished work. Initializer schema checks are separate from migrations, which run only through explicit commands.

## Operational boundaries

No automatic trimming or receipt expiry is implemented. Retain receipts at least as long as the supported stream/redrive horizon. Broker durability/AOF, no-eviction storage, production TLS/ACLs and backup/restore are deployment responsibilities; a Valkey server losing acknowledged data is not solved solely by worker restart recovery. Published outbox rows are retained for operator investigation/replay. There is no general redrive endpoint in this implementation: operators must preserve original event identity and use an approved controlled procedure.

[Next: Scoped owner policies and conditional snapshots](02-scoped-policy-and-client-flow.md)
