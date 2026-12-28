# 01 · NA-A03 Realtime consumer: durable receipts and crash recovery

[Realtime index](README.md) · [Previous: Identity producer](../identity/12-outbox-code-and-logic.md) · [Shared stream/worker code](../../shared/01-durable-events.md)

## Understand the business effect

This consumer records ONE revoked session in Realtime's own revoked_sessions table. It does not revoke every device, read Identity's database, issue socket tickets or disconnect sockets yet. NA-A04 will use this projection. The durable logical consumer/group name is realtime-revocations-v1; process instance names change on restart without bypassing prior receipts.

```text
stream entry → validate → BEGIN
 → insert unique (consumer_name,event_id) receipt
 → only when newly inserted: write revoked-session projection
 → COMMIT → XACK

crash before COMMIT: neither write survives
crash after COMMIT: receipt skips effect on recovery, then ACK
```

A receipt is not an in-memory Set. It survives process restart and serializes two independent consumers. It must commit with the business effect; acknowledging first or committing the receipt first would lose work on a crash.

## services/realtime/src/events/database.ts

Realtime requires its own connection URL and circleup_realtime database. It cannot silently reuse the Identity URL.

[Open source](../../../services/realtime/src/events/database.ts).

### realtimePool

```ts
/** Realtime owns a separate database; never fall back to Identity's connection string. */
export function realtimePool(url = process.env.REALTIME_DATABASE_URL): pg.Pool {
  if (!url) throw new Error('REALTIME_DATABASE_URL is required');
  return new pg.Pool({ connectionString: url, max: 5,
    connectionTimeoutMillis: 2000, statement_timeout: 5000, idleTimeoutMillis: 10_000 });
}
```

Validate required configuration and create a bounded pool: five connections, two-second acquisition limit, five-second statement timeout. Pool construction is not a migration or proof of readiness.

### migrateRealtime

```ts
/** Serialize one-off migrations and record their version only after all statements succeed. */
export async function migrateRealtime(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const database = (await client.query('SELECT current_database() AS name')).rows[0].name;
    if (database !== 'circleup_realtime') throw new Error('Realtime requires circleup_realtime');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('realtime:migrations',0))");
    await client.query(`CREATE SCHEMA IF NOT EXISTS realtime;
      CREATE TABLE IF NOT EXISTS realtime.schema_migrations(version integer PRIMARY KEY)`);
    if (!(await client.query('SELECT version FROM realtime.schema_migrations WHERE version=1')).rowCount) {
      const location = process.env.REALTIME_MIGRATIONS_DIR
        ? join(process.env.REALTIME_MIGRATIONS_DIR, '001_revocation_receipts.sql')
        : new URL('../../migrations/001_revocation_receipts.sql', import.meta.url);
      await client.query(readFileSync(location, 'utf8'));
      await client.query('INSERT INTO realtime.schema_migrations VALUES(1)');
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}
```

Reserve one connection, BEGIN, check the dedicated database name and lock migration ownership. Create a schema/version table, execute migration 001 only when absent and record its version in that transaction. Source commands resolve SQL beside the module; images use REALTIME_MIGRATIONS_DIR to locate packaged files after bundling. COMMIT succeeds together; ROLLBACK on failure; finally release. Workers never run this implicitly.

## services/realtime/src/events/repository.ts

processed_events has a composite key for logical consumer and business UUID. revoked_sessions stores the actual local effect. delivery_failures retains a per-entry attempt budget across restarts.

[Open source](../../../services/realtime/src/events/repository.ts).

### constructor

```ts
/** Receive only Realtime's pool; never read the producer's private database. */
  constructor(private readonly pool: Pool) {}
```

Receive only the consumer-owned pool; the producer database remains private.

### ready

```ts
/** Fail worker initialization if its own migration is missing. */
  async ready(): Promise<void> {
    await this.pool.query('SELECT event_id FROM realtime.processed_events LIMIT 0');
    await this.pool.query('SELECT session_id FROM realtime.revoked_sessions LIMIT 0');
    await this.pool.query('SELECT entry_id FROM realtime.delivery_failures LIMIT 0');
  }
```

Probe all three required tables before delivery, without retrieving private event/session data.

### apply

```ts
/** Unique receipt insertion serializes duplicate event application, including across processes. */
  async apply(event: RevocationEvent, beforeCommit?: () => Promise<void>): Promise<boolean> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const receipt = await client.query(
        'INSERT INTO realtime.processed_events(consumer_name,event_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id',
        [revocationGroup, event.id],
      );
      if (receipt.rowCount) {
        await client.query(
          `INSERT INTO realtime.revoked_sessions(session_id,user_id,revoked_at,source_event_id)
           VALUES($1,$2,$3,$4) ON CONFLICT(session_id) DO NOTHING`,
          [event.data.sessionId, event.data.userId, event.occurredAt, event.id],
        );
        await beforeCommit?.();
      }
      await client.query('COMMIT');
      return receipt.rowCount === 1;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
```

BEGIN and insert receipt with ON CONFLICT DO NOTHING RETURNING. The unique key serializes concurrent same-event inserts. Only the caller obtaining a new receipt executes the projection SQL. session_id prevents duplicate revocation projection rows; source_event_id retains provenance. beforeCommit is a test-only injection hook when passed; production does not provide it. Commit receipt/effect together; rollback both if SQL or hook fails; always release. Returning true means a newly applied receipt; false means already processed. An upsert alone is not a substitute for the receipt gate.

### failed

```ts
/** Count processing failures durably; a restart must not reset the retry budget. */
  async failed(entryId: string): Promise<number> {
    return (await this.pool.query<{ attempts: number }>(
      `INSERT INTO realtime.delivery_failures(consumer_name,entry_id,attempts,last_error)
       VALUES($1,$2,1,'PROCESSING_FAILED') ON CONFLICT(consumer_name,entry_id)
       DO UPDATE SET attempts=realtime.delivery_failures.attempts+1 RETURNING attempts`,
      [revocationGroup, entryId],
    )).rows[0].attempts;
  }
```

Increment failure attempts in PostgreSQL using consumer identity plus stream ENTRY ID. The entry ID identifies a delivery/recovery retry, while the event UUID identifies the business effect. The safe failure category is fixed; no raw event/SQL error is logged. If the database itself is unavailable, this operation fails too and the original remains pending for a later attempt.

## services/realtime/src/events/consumer.ts

The in-memory recovery cursor is a scan position, not the durable deduplication record. Pending ownership and receipts remain in Valkey/PostgreSQL after restart.

[Open source](../../../services/realtime/src/events/consumer.ts).

### constructor

```ts
/** Keep logical receipts fixed while this name identifies one worker's stream ownership. */
  constructor(
    private readonly repository: RevocationRepository,
    private readonly stream: EventStream,
    private readonly name: string,
    private readonly idleMs = 30_000,
    private readonly maxAttempts = 5,
  ) {
    if (!name || idleMs < 0 || maxAttempts < 1) throw new Error('Invalid consumer configuration');
  }
```

Receive repository, stream and unique instance name, with normal 30-second claim-idle threshold and five-failure budget. Tests may inject zero idle time for deterministic recovery, rather than sleeping 30 seconds. Group/receipt identity remains fixed separately.

### process

```ts
/** Reclaimed and new entries use the same idempotent processing path. */
  async process(entry: StreamEntry, afterCommit?: (entry: StreamEntry) => Promise<void>): Promise<void> {
    try {
      if (Buffer.byteLength(entry.body) > 16_384) throw new Error('INVALID_EVENT');
      const body = JSON.parse(entry.body);

      // This consumer owns revocations only. Validate other Identity events before acknowledging them.
      if (body.type === 'policy.changed' && body.source === 'identity') {
        identityPolicyEvent(body);
        await this.stream.ack(entry.id);
        return;
      }

      if (body.type === 'member.became_adult') {
        becameAdultEvent(body);
        await this.stream.ack(entry.id);
        return;
      }

      const event = revocationEvent(body);

      await this.repository.apply(event);
    } catch {
      if (await this.repository.failed(entry.id) < this.maxAttempts) return;
      // A failed DLQ append throws and deliberately leaves the original pending.
      await this.stream.deadLetter(entry);
      await this.stream.ack(entry.id);
      return;
    }
    // A lost ACK or crash here must not cause another application after restart.
    await afterCommit?.(entry);
    await this.stream.ack(entry.id);
  }
```

Reject oversized input before JSON parsing. Policy changes and "now 18" events belong to other readers of this stream, so they are checked, acknowledged and skipped. For a revocation, validate its contract and await the receipt/effect transaction. Processing failure increments a durable budget. Before exhaustion return WITHOUT ACK so it remains pending. At exhaustion append a bounded dead letter, await confirmation, then ACK. A failed DLQ append leaves the original pending. The optional afterCommit hook sits outside the processing catch, so simulated ACK-gap crashes do not reclassify an already committed effect as handler failure. Then ACK. A lost ACK/restarted process sees the stored receipt and skips reapplication.

### tick

```ts
/** Bounded polling plus recovery cursor ensures neither new work nor old pending entries starve. */
  async tick(afterCommit?: (entry: StreamEntry) => Promise<void>): Promise<number> {
    const recovery = await this.stream.recover(this.name, this.cursor, this.idleMs);
    this.cursor = recovery.cursor;
    const entries = [...recovery.entries, ...await this.stream.read(this.name)];
    for (const entry of entries) await this.process(entry, afterCommit);
    return entries.length;
  }
```

Scan recoverable pending entries using the stored cursor, update the scan position, then read new entries and pass both lists through the same process method. Batches are bounded. Receipts protect overlap if another worker is slow or recovery/new entries duplicate the same business event. The returned count reports entries attempted, not guaranteed completed business effects.

## services/realtime/src/events/worker.ts

Run independently from HTTP. A healthy stub HTTP process does not establish this worker is caught up.

[Open source](../../../services/realtime/src/events/worker.ts).

### main

```ts
/** Persist revocations for NA-A04; this worker does not yet disconnect sockets or issue tickets. */
async function main(): Promise<void> {
  if (!process.env.EVENTS_VALKEY_URL) throw new Error('Event transport configuration missing');
  const stream = new EventStream(process.env.EVENTS_VALKEY_URL);
  const pool = realtimePool();
  pool.on('error', () => console.error('Realtime consumer database unavailable'));
  const repository = new RevocationRepository(pool);
  const consumer = new RevocationConsumer(repository, stream, workerName());
  await runWorker(async () => {
    await repository.ready();
    await stream.ready();
    await stream.group();
  }, () => consumer.tick(), async () => {
    stream.close();
    await pool.end();
  });
}
```

Require broker configuration, create Realtime-only pool and a unique worker instance name, then enter the shared loop. Initialize checks schema, transport and idempotent group creation. close stops the connection and pool. Safe configuration/dependency categories are logged; event bodies and credentials are not.

## services/realtime/src/events/migrate.ts

A one-off command applies the schema before the worker starts.

[Open source](../../../services/realtime/src/events/migrate.ts).

### main

```ts
/** Apply Realtime's schema as a one-off command, never implicitly during event delivery. */
async function main(): Promise<void> {
  const pool = realtimePool();
  pool.on('error', () => console.error('Realtime migration database unavailable'));
  try {
    await migrateRealtime(pool);
    console.log('Realtime event migration is current');
  } finally { await pool.end(); }
}
```

Create the service-owned pool, await versioned migration and print success. finally closes the pool. The final catch reports a safe failure and non-zero exit status instead of leaking connection/SQL messages.

## Evidence and exercises

Real PostgreSQL/Valkey tests terminate a publisher after XADD, a consumer before COMMIT and a consumer after COMMIT-before-ACK. A new child process recovers pending entries. Tests also race eight receipt inserts and count the actual effect callback, verify rollback leaves no receipt/projection, persist poison retries across a new consumer instance and fail dead-letter publication to prove the original stays pending.

Exercise: explain why a new process name must not become consumer_name in the receipt key. Predict a crash after receipt insert but before projection update and find the transaction that prevents lost work. Explain why ACK cannot be placed in finally. To add socket disconnects in NA-A04, design reconnect/authorization checks against durable revocation state as well as live notifications; a network side effect does not automatically become exactly once.

No automatic receipt/stream retention or general redrive endpoint is implemented. Oversized entries require operator intervention; do not truncate-and-ACK them. Dead-letter records preserve untrusted bodies, so apply restricted access and an agreed retention/redrive horizon.

## Migration 001: receipt, projection and failure budget

[Actual SQL](../../../services/realtime/migrations/001_revocation_receipts.sql):

```sql
CREATE SCHEMA IF NOT EXISTS realtime;
CREATE TABLE realtime.processed_events (
  consumer_name text NOT NULL,
  event_id uuid NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(consumer_name,event_id)
);
CREATE TABLE realtime.revoked_sessions (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  revoked_at timestamptz NOT NULL,
  source_event_id uuid NOT NULL
);
CREATE TABLE realtime.delivery_failures (
  consumer_name text NOT NULL,
  entry_id text NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0),
  last_error text NOT NULL CHECK(last_error='PROCESSING_FAILED'),
  PRIMARY KEY(consumer_name,entry_id)
);
```

processed_events records a successful logical consumer/event pair. Its two-column PRIMARY KEY means two different consumers may each process E once, but two instances of this same consumer cannot both insert E. ON CONFLICT DO NOTHING treats an existing receipt as a normal duplicate, not an error. RETURNING reports a newly inserted row; rowCount is zero for a duplicate. The code checks that count before applying the effect. A concurrent insert waits for the first transaction's outcome: after its commit, the second sees a duplicate; after rollback, the second can insert and apply.

revoked_sessions is the projection, meaning the consumer's stored view of a revoked login. Its session key protects one row per family. user_id does not reference Identity's private tables; source_event_id records which event produced the row. delivery_failures counts a stream entry's failed processing across worker restarts. This is separate from the event receipt because an unparseable body may not contain any valid event UUID. CHECK constrains allowed error categories. No TTL or automatic deletion is implemented.

Concrete example: stream entries 100-0 and 101-0 both contain business event E for S1. Entry 100-0 commits receipt E and projection S1. The worker crashes before ACK. A new instance reclaims 100-0 and also reads 101-0. Both find receipt E, skip the effect and ACK their own transport IDs. S2 for the same user stays unchanged. If the first process died before COMMIT, PostgreSQL rolls both writes back and recovery is allowed to apply E.

Troubleshooting: a missing table means run the explicit migration against circleup_realtime first. A retrying worker with no progress means inspect configuration and storage/broker availability using safe logs. Poison entries need the original DLQ body inspected through restricted tooling; do not paste tokens/credentials or raw bodies into logs. Hosted CI, deployment and socket enforcement are not proven by a healthy worker message.
