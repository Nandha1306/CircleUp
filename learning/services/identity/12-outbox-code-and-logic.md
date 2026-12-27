# 12 · NA-A03 producer: explain the code and the transaction logic

[Previous: NA-A03 plan](11-outbox-and-deduplication-plan.md) · [Identity index](README.md) · [Next: Realtime consumer](../realtime/01-revocation-consumer.md)

## Flow and changes from NA-A02

**Study goal:** Follow each producer function with concrete values and explain why revocation, publication and retry happen in this order.

Previously logout/replay only updated identity.sessions. Now that same connection also inserts an immutable account.revoked event in event_outbox. Migration 003 adds this table; accounts and earlier session credentials remain compatible. A producer-owned UUID, type/source/version, occurredAt, subject/user ID, requestId and sessionId are stored once. No user-profile or credential data is published.

```text
HTTP request.id → SessionService.logout/refresh
 → SessionQueries.revoke: conditional active→revoked update
 → enqueueRevocation on SAME PoolClient
 → COMMIT → HTTP response (or replay 401 after commit)

publisher process → claim due rows → XADD → mark published
```

Routes now pass request.id into the session methods. Their optional context argument defaults to a generated UUID for older non-HTTP/test callers, preserving compatibility without reading an HTTP global. Repeat revocation has no new transition/event.

## The revocation-to-outbox bridge

```ts
/** Persist revocation for this login only; unrelated device sessions remain active. */
  async revoke(sessionId: string, now: Date, requestId: string = randomUUID()): Promise<void> {
    // Only the first transition queues an event, including when revocations race.
    const changed = await this.client.query<{ accountId: string }>(
      `UPDATE identity.sessions SET revoked_at=$2 WHERE id=$1 AND revoked_at IS NULL
       RETURNING account_id AS "accountId"`,
      [sessionId, now],
    );
    const account = changed.rows[0];
    if (!account) return;

    await enqueueRevocation(this.client, {
      id: randomUUID(),
      type: 'account.revoked', version: 1, source: 'identity',
      occurredAt: now.toISOString(), subject: account.accountId, requestId,
      data: { userId: account.accountId, sessionId },
    });
  }
```

The conditional UPDATE returns account ID only for the first revocation. Concurrent UPDATEs lock/recheck the same row, so a loser finds it already revoked and queues nothing. Construct event ID/time once and insert through the caller's PoolClient. A validation/insert error throws inside the business transaction, rolling back the revocation too. Replay still throws its 401 outside the transaction so a successful revocation/event commit survives. Do not contact Valkey here.


## services/identity/src/events/repository.ts

OutboxClaim carries ID, immutable payload, temporary lease token and attempt count. Database time coordinates leases across publishers with different process clocks.

[Open source](../../../services/identity/src/events/repository.ts).

### enqueueRevocation

```ts
/** Queue an immutable event on the caller's connection, never on a second transaction. */
export async function enqueueRevocation(client: PoolClient, event: RevocationEvent): Promise<void> {
  revocationEvent(event);
  await client.query(
    'INSERT INTO identity.event_outbox(id,session_id,payload) VALUES($1,$2,$3)',
    [event.id, event.data.sessionId, event],
  );
}
```

Validate the event before insertion. The caller passes its current transaction connection, so no independent commit can leave a revoked family without its event. SQL uses separate parameters; JSON is stored intact. Unique session_id enforces this one-time transition even if a future caller accidentally queues it twice.

### constructor

```ts
/** Share Identity storage; every claim is one atomic SQL statement. */
  constructor(private readonly pool: Pool) {}
```

Reuse Identity's pool. No connection is acquired until ready/claim/bookkeeping runs.

### ready

```ts
/** Confirm the migration exists without fetching event bodies. */
  async ready(): Promise<void> {
    await this.pool.query('SELECT id FROM identity.event_outbox LIMIT 0');
  }
```

Probe only schema availability, not event bodies. Migration 003 must exist before workers or session readiness succeed.

### claim

```ts
/** Claim one bounded batch atomically; no database lock remains during network publication. */
  async claim(limit = 10, leaseMs = 60_000): Promise<OutboxClaim[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || leaseMs < 1000) {
      throw new Error('Invalid outbox claim configuration');
    }
    const token = randomUUID();
    return (await this.pool.query<OutboxClaim>(
      `WITH due AS (
        SELECT id FROM identity.event_outbox
        WHERE published_at IS NULL AND next_attempt_at <= clock_timestamp()
          AND (lease_until IS NULL OR lease_until <= clock_timestamp())
        ORDER BY (session_id IS NULL),created_at,id LIMIT $1 FOR UPDATE SKIP LOCKED
      )
      UPDATE identity.event_outbox o SET lease_token=$2,
        lease_until=clock_timestamp()+($3 * interval '1 millisecond'),attempts=attempts+1
      FROM due WHERE o.id=due.id
      RETURNING o.id,o.payload,o.lease_token AS "leaseToken",o.attempts`,
      [limit, token, leaseMs],
    )).rows;
  }
```

Validate bounded batch configuration; defaults are ten rows and a 60-second lease. Generate a fencing token for this batch. The CTE selects due unpublished rows whose lease is absent/expired, ordered and locked with SKIP LOCKED. `session_id IS NULL` is false for a sign-out and true for a birthday event ([lesson 19](19-turning-18.md)). PostgreSQL sorts false before true, so sign-outs always go first, then older rows before newer ones. The UPDATE saves token/deadline and increments attempts in the SAME atomic statement; locks end before Valkey I/O. Independent workers get disjoint live claims. If a lease expires during a slow pass, duplicate publication is still possible and safe through receipts; no global ordering is promised for future event types.

### published

```ts
/** Fence completion by token so a stale worker cannot acknowledge a newer worker's lease. */
  async published(claim: OutboxClaim): Promise<void> {
    await this.pool.query(
      `UPDATE identity.event_outbox SET published_at=clock_timestamp(),lease_token=NULL,
         lease_until=NULL,last_error=NULL WHERE id=$1 AND lease_token=$2`,
      [claim.id, claim.leaseToken],
    );
  }
```

Set published time only after transport success. Match both event UUID and claim token; a stale worker cannot mark another worker's newer lease complete. Clearing the lease releases bookkeeping state, not event history.

### retry

```ts
/** Preserve the original envelope and retry with capped exponential backoff after ambiguous outcomes. */
  async retry(claim: OutboxClaim): Promise<void> {
    const delayMs = Math.min(60_000, 250 * 2 ** Math.min(claim.attempts, 8));
    await this.pool.query(
      `UPDATE identity.event_outbox SET lease_token=NULL,lease_until=NULL,
         next_attempt_at=clock_timestamp()+($3 * interval '1 millisecond'),
         last_error='PUBLISH_UNAVAILABLE' WHERE id=$1 AND lease_token=$2`,
      [claim.id, claim.leaseToken, delayMs],
    );
  }
```

Keep the payload/UUID unchanged. Cap exponential delay at 60 seconds and store only PUBLISH_UNAVAILABLE. Match the lease token before releasing it; a stale worker cannot reset newer work. An unknown publish outcome is retryable because consumer receipts tolerate another stream entry. No rows are silently deleted or marked successful on failure.

## services/identity/src/events/publisher.ts

The publisher runs one bounded pass. A transport error is separated from the business HTTP transaction, so a committed logout stays committed when Valkey is down.

[Open source](../../../services/identity/src/events/publisher.ts).

### constructor

```ts
/** Receive storage and transport so failures can be tested without changing business code. */
  constructor(private readonly repository: OutboxRepository, private readonly stream: Pick<EventStream, 'publish'>) {}
```

Receive a repository and only the publish capability needed here. Pick<EventStream, publish> is TypeScript syntax selecting that method from an interface; a controlled failure adapter can satisfy it in tests.

### tick

```ts
/** A fault hook lets acceptance tests terminate after XADD but before publication bookkeeping. */
  async tick(afterPublish?: (claim: OutboxClaim) => Promise<void>): Promise<number> {
    const claims = await this.repository.claim();
    for (const claim of claims) {
      try {
        const event = claim.payload.type === 'member.became_adult'
          ? becameAdultEvent(claim.payload)
          : revocationEvent(claim.payload);

        await this.stream.publish(JSON.stringify(event));
        await afterPublish?.(claim);
        await this.repository.published(claim);
      } catch {
        // Unknown publish outcomes are retried with the original UUID, never declared successful.
        await this.repository.retry(claim);
      }
    }
    return claims.length;
  }
```

The table holds two types of event: a revoked login, and a member who turned 18 ([lesson 19](19-turning-18.md)). Each type has its own check. Claim records, validate/serialize the PERSISTED envelope and await XADD. Then mark publication with the claim token. If publication/bookkeeping fails, release into backoff using the same UUID. afterPublish is a test hook for the exact crash gap; production worker passes none. A real process exit there bypasses finally/catch and leaves the lease, proving restart recovery. Returning claims.length reports attempted claimed work, not a count of confirmed successful publications.

## services/identity/src/events/worker.ts

This is an explicit publisher process, not an HTTP route or hidden background task. See shared worker/transport lesson for bounded retries and TLS rules.

[Open source](../../../services/identity/src/events/worker.ts).

### main

```ts
/** Run separately from HTTP: a broker outage cannot block a committed logout response. */
async function main(): Promise<void> {
  if (!process.env.EVENTS_VALKEY_URL) throw new Error('Event transport configuration missing');
  const stream = new EventStream(process.env.EVENTS_VALKEY_URL);
  const pool = createIdentityPool();
  pool.on('error', () => console.error('Identity publisher database unavailable'));
  const repository = new OutboxRepository(pool);
  const publisher = new OutboxPublisher(repository, stream);
  await runWorker(async () => {
    await repository.ready();
    await stream.ready();
  }, () => publisher.tick(), async () => {
    stream.close();
    await pool.end();
  });
}
```

Require transport configuration, create lazy transport and Identity-only pool, attach a safe pool error listener, compose repository/publisher and enter runWorker. Each initialize confirms the outbox schema and broker PING. close disconnects and ends the pool. The final catch sets a non-zero exit code for configuration failure without exposing the connection URL.

## Verify and modify independently

The event acceptance tests use separate PostgreSQL databases and Valkey. Tests force outbox validation failure after UPDATE and prove rollback, reject stale lease completion, simulate unavailable publishing, disconnect/reconnect the actual transport, and terminate a child after XADD but before marking publication. Restart may create two stream entries, but both retain the original UUID. See Realtime's lesson for receipt/crash tests and the service README for commands.

Exercise: predict why replacing event.id in tick would cause two logical consumer effects, and why holding SQL locks across XADD would tie HTTP/storage capacity to broker latency. To add another producer event, agree its schema/consumer handler and transaction boundary first; do not simply pass it into this revocation-only validator.

Local database migration/worker setup remains an explicit action; implementation tests never migrated the existing developer database.

## Migration 003: understand the stored columns

[Actual SQL](../../../services/identity/migrations/003_identity_event_outbox.sql):

```sql
CREATE TABLE identity.event_outbox (
  id uuid PRIMARY KEY,
  session_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_token uuid,
  lease_until timestamptz,
  last_error text CHECK (last_error IS NULL OR last_error = 'PUBLISH_UNAVAILABLE'),
  UNIQUE(session_id)
);
-- Events survive account deletion; only the producer's one-time session transition is unique.
CREATE INDEX identity_outbox_due ON identity.event_outbox(next_attempt_at)
  WHERE published_at IS NULL;
```

uuid stores an identifier; PRIMARY KEY requires uniqueness and a value. jsonb stores the complete validated envelope as queryable JSON. timestamptz stores an instant, independently of how a client displays its timezone. NULL published_at means not yet confirmed. DEFAULT now() supplies the creation/due time when insertion omits those fields. CHECK rejects invalid attempt/error values. UNIQUE(session_id) is an additional guard against two logical revocations for one family. No foreign key cascades away an undelivered event when an account is deleted. The partial index includes only unpublished rows, speeding the due-work scan. Migration 010 later allows an empty session_id, but only for `member.became_adult` events, which are not about a login. Migration 003 is additive: apply it before updated session startup; it does not change JWT formats or account rows. The migration runner records version 3 once and rolls back on failure.

SQL reading aids: WITH due AS (...) names a temporary query result, called a common table expression (CTE). FOR UPDATE locks selected rows until the claim statement finishes; SKIP LOCKED lets another publisher choose other work instead of waiting for those rows. RETURNING supplies updated values directly to TypeScript. Placeholders such as $1 get values from the separate array, so values are not concatenated into SQL. A lease is temporary ownership after those locks have ended. The token acts like a claim receipt: an old worker presenting an obsolete token cannot mark a newer claim complete.

Concrete retry trace: event E is stored once for family S. Worker A appends E, then dies before updating published_at. After 60 seconds, B claims the row and appends E again. Valkey now has two entry IDs containing E; Realtime's unique receipt for E allows one committed effect. Retry delays start at 500 ms for attempt 1, then 1 s, 2 s and so on, capped at 60 s; a crash instead waits for lease expiry.

## Commands, configuration and images

Root scripts start separate publisher/consumer processes through tsx, which executes TypeScript in Node. --env-file reads the ignored configuration files; it does not create a database. ioredis is the established Valkey client; pg manages PostgreSQL connections. Each Docker build bundles its own worker and migration entry point and copies the runtime event schema/SQL. Source migrations resolve beside their module; bundled migrations use the image's explicit migrations-directory variable. See [service operations](../../../services/realtime/README.md) for the exact commands and expected behavior.


[Next: Scoped policy and history](13-scoped-policy.md)

The [live session integration lesson](../realtime/11-live-revocation-and-tls.md) covers the shared consumer.
