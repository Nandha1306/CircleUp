# 09 · Actual producers and verified member access

[Previous: platform adapters](08-web-mobile-integration.md) · [Index](README.md) · [Next: member screens and verification](10-member-screens-and-verification.md)

**Study goal:** Trace one actual pin or membership change from its owner database to another signed-in client, and explain why every API verifies its caller.

## 1. Understand the flow before reading functions

Member → Groups/Location HTTP → verify Identity access token → check group membership → business transaction + outbox INSERT → COMMIT → producer worker → owner stream → Realtime group-feed worker → bounded replay metadata → socket invalidation → authorized HTTP snapshot → UI apply. An outbox is a database table holding changes that still need delivery. An invalidation says “reload current data”; it does not carry coordinates or execute a business action.

The earlier A05 helper tests used synthetic memberships and direct ingestion. This increment connects actual registration/session providers, the Identity eligibility RPC, Groups joins, Location snapshots and automatic publishers. Email delivery remains the guarded fake mailbox in acceptance; no real email provider or device GPS was added.

## 2. TypeScript syntax used in this increment

`type Producer = 'groups' | 'location'` permits one of two literal strings. `Record<number, string>` describes a map from migration version to SQL. `private readonly pool: Pool` in a constructor both receives a connection pool and stores it as `this.pool`; expanded, declare the property then assign it. `PoolClient` is one reserved database connection, which is necessary to keep statements in one transaction. A `Promise<void>` finishes later without returning a business value. `await` waits inside this function; it does not block every other request.

`{ groupId, ...detail }` copies the extra properties into a new object. The equivalent beginner form is `{ groupId: groupId, userId: detail.userId, action: detail.action, revision: detail.revision }` when detail exists. SQL `$1`/`$2` placeholders receive values separately from SQL text. The table name is chosen from a fixed internal map, never a request parameter.

## 3. Persist the event on the owner transaction

[Actual source](../../../packages/events/producer.ts)

```ts
export function producerEnabled(): boolean {
  return memberMode() || process.env.GROUP_EVENTS_ENABLED === '1';
}
```

Real member mode requires the outbox. Only old isolated local fixtures can keep their earlier schema; `GROUP_EVENTS_ENABLED=1` explicitly enables events for a fixture. Missing migration in real mode fails the write instead of quietly dropping the event.

[Actual source](../../../packages/events/producer.ts)

```ts
export async function queueGroupChange(
  client: PoolClient,
  source: Producer,
  groupId: string,
  detail?: { userId: string; action: 'joined' | 'removed' | 'left' | 'transferred'; revision: number },
): Promise<void> {
  if (!producerEnabled()) return;
  const event = {
    id: randomUUID(), type: source === 'groups' ? 'membership.changed' : 'location.changed',
    version: 1, source, occurredAt: new Date().toISOString(), subject: groupId, requestId: randomUUID(),
    data: source === 'groups' ? { groupId, ...detail } : { groupId },
  };
  groupInvalidation(event);
  await client.query(`INSERT INTO ${tables[source]}(id,payload) VALUES($1,$2)`, [event.id, event]);
}
```

Input example: source `location`, group G1. Output: a new event UUID E1, `location.changed`, and `{groupId: G1}`. `groupInvalidation` runs schema validation before INSERT. Groups additionally supplies the affected user, action and current revision. This function receives the caller’s existing client: it does not open or commit an independent transaction.

Read [Groups createGroup](../../../services/groups/src/repositories/group.repository.ts) and [membership bump](../../../services/groups/src/actions.ts): create/join/leave/remove/transfer enqueue before COMMIT. If enqueue or the business change fails, ROLLBACK removes both. Location does the same for a new pin/share, higher-sequence point and stop. The idempotency helper calls the insertion callback only for a first request, so an accepted retry returns the prior result without a second pin/event.

## 4. Deliver without holding database locks over the network

[Actual source](../../../packages/events/producer.ts)

```ts
async tick(publish: (body: string) => Promise<unknown>): Promise<number> {
    const token = randomUUID();
    const table = tables[this.source];
    const rows = (await this.pool.query<{ id: string; payload: unknown }>(
      `WITH due AS (SELECT id FROM ${table} WHERE published_at IS NULL AND next_attempt_at<=now()
       AND (lease_until IS NULL OR lease_until<=now()) ORDER BY created_at,id LIMIT 10 FOR UPDATE SKIP LOCKED)
       UPDATE ${table} o SET lease_token=$1,lease_until=now()+interval '60 seconds',attempts=attempts+1
       FROM due WHERE o.id=due.id RETURNING o.id,o.payload`, [token],
    )).rows;
    for (const row of rows) {
      try {
        await publish(JSON.stringify(row.payload));
        await this.pool.query(`UPDATE ${table} SET published_at=now(),lease_token=NULL,lease_until=NULL
          WHERE id=$1 AND lease_token=$2`, [row.id, token]);
      } catch {
        await this.pool.query(`UPDATE ${table} SET lease_token=NULL,lease_until=NULL,
          next_attempt_at=now()+interval '5 seconds' WHERE id=$1 AND lease_token=$2`, [row.id, token]);
      }
    }
    return rows.length;
  }
```

The common table expression `WITH due AS (...)` selects at most ten due rows. `FOR UPDATE SKIP LOCKED` lets workers skip rows another worker is claiming. UPDATE records a 60-second lease and random token. The statement finishes before `publish`, so a slow stream cannot hold the claim transaction open. Successful XADD is followed by marking the row published only if its lease token still matches.

Failure leaves `published_at` empty, clears this lease and schedules another attempt after five seconds. If the process dies after XADD but before the mark, a later attempt can publish E1 again with a different Valkey entry ID. The unchanged business UUID makes replay append duplicate-safe. This is at-least-once delivery, not exactly-once network transport. Published rows currently have no retention/pruning job; add an owner-approved retention policy after operational requirements are measured.

## 5. Consume the real owner streams

[Actual source](../../../services/realtime/src/group-feed.ts)

```ts
async tick(): Promise<number> {
    const recovery = await this.stream.recover(this.name, this.cursor, this.idleMs);
    this.cursor = recovery.cursor;
    const entries = [...recovery.entries, ...await this.stream.read(this.name)];
    for (const entry of entries) {
      let invalidation: ReturnType<typeof groupInvalidation>;
      try {
        if (Buffer.byteLength(entry.body) > 16_384) throw new Error('Oversized group event');
        const event = JSON.parse(entry.body);
        if (event.source !== this.source) throw new Error('Wrong producer');
        invalidation = groupInvalidation(event);
      } catch {
        const consumer = `${groupFeedName}:${this.source}`;
        const attempts = (await this.pool.query<{ attempts: number }>(
          `INSERT INTO realtime.delivery_failures(consumer_name,entry_id,attempts,last_error)
           VALUES($1,$2,1,'PROCESSING_FAILED') ON CONFLICT(consumer_name,entry_id)
           DO UPDATE SET attempts=realtime.delivery_failures.attempts+1 RETURNING attempts`, [consumer, entry.id],
        )).rows[0].attempts;
        if (attempts < 5) continue;
        await this.stream.deadLetter(entry);
        await this.stream.ack(entry.id);
        continue;
      }
      // A cache outage is retried as dependency work, not misclassified as a poison event.
      await this.replay.append(invalidation.groupId, invalidation.id, invalidation.kind);
      // The replay effect/dedup is committed atomically in cache before this acknowledgement.
      // Cache reset is recoverable by snapshot; unlike A03 this is not a durable business effect.
      await this.stream.ack(entry.id);
    }
    return entries.length;
  }
```

A consumer group remembers which transport entries are pending. Recover abandoned entries first, then read bounded new work. Parse and validate size/schema/source. Invalid data increments the persistent five-attempt budget; after five, confirm preservation in the dead-letter stream before ACK. A cache outage happens outside that validation catch, so a valid event stays pending instead of being misclassified as poison.

For a valid event, append safe metadata and await confirmation before ACK. The append and event-ID dedup are atomic in replay storage. Replay itself is disposable: a cache reset requests an authorized snapshot. Unlike A03 session revocation, this is not a durable business projection that needs a receipt table. The constructor accepts `Pick<ValkeyReplay, 'append'>`: Pick is a TypeScript utility that selects only the append method from that type. Production still passes the actual ValkeyReplay object; a failure test can supply a per-consumer wrapper without changing the cache shared by the independent producer loop. This follows the existing OutboxPublisher transport interface pattern. The production idle threshold is 30 seconds; the fixture uses zero to exercise recovery quickly. Oversized bodies remain pending for operator handling because the existing dead-letter adapter refuses to truncate them.

[group-feed-worker.ts](../../../services/realtime/src/group-feed-worker.ts) starts two adapters: `groups.events` and `location.events`, using logical group `realtime-group-feed-v1`. [producer-worker.ts](../../../packages/events/producer-worker.ts) runs one source per process and uses only that source database. Shared [runWorker](../../shared/01-durable-events.md) handles bounded retry waits and shutdown. Realtime never receives the Groups/Location database credential.

## 6. Why a new location event?

[Actual source](../../../packages/events/group.ts)

```ts
export function groupInvalidation(input: unknown): {
  id: string; groupId: string; kind: 'membership.changed' | 'share.stopped' | 'snapshot.changed';
} {
  const serialized = JSON.stringify(input);
  if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 16_384) throw new Error('INVALID_GROUP_EVENT');
  if (!valid(input)) throw new Error('INVALID_GROUP_EVENT');
  const event = input as { id: string; type: 'membership.changed' | 'share.stopped' | 'location.changed'; source: string; data: { groupId: string } };
  if (event.type === 'membership.changed' && event.source === 'groups' ||
      ['share.stopped', 'location.changed'].includes(event.type) && event.source === 'location') {
    return { id: event.id.toLowerCase(), groupId: event.data.groupId.toLowerCase(), kind: event.type === 'location.changed' ? 'snapshot.changed' : event.type };
  }
  throw new Error('UNSUPPORTED_GROUP_EVENT');
}
```

`membership.changed` maps to the matching replay kind; `share.stopped` remains supported. The additive schema event `location.changed` maps to `snapshot.changed`, covering a pin, point, consent or cleanup change without inventing an incorrect share-stop event. No private Identity event can enter group history through this adapter. Read the [schema](../../../docs%20v2/valkey-events.schema.json).

## 7. Verify a member before business handlers

[Actual source](../../../packages/member-auth/requests.ts)

```ts
export function memberMode(): boolean {
  return Boolean(process.env.MEMBER_JWT_PUBLIC_KEY_FILE);
}
```

[Actual source](../../../packages/member-auth/requests.ts)

```ts
export function memberFor(request: FastifyRequest): Actor | undefined {
  return principals.get(request);
}
```

[Actual source](../../../packages/member-auth/requests.ts)

```ts
export function installMembers(app: FastifyInstance): void {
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
  app.addHook('onReady', async () => { await ready; await status.ready(); });
  app.addHook('preHandler', async (request, reply) => {
    if (!request.url.startsWith('/v1/') || request.method === 'OPTIONS') return;
    const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];
    try {
      if (!token || token.length > 8192) throw new Error('Missing member token');
      if (request.url.startsWith('/v1/admin/policies/')) {
        const actor = await (await ready).admin.verify(token);
        await status.check(actor.userId, actor.sessionId);
        admins.set(request, actor);
      } else {
        const actor = await (await ready).member.verify(token);
        await status.check(actor.userId, actor.sessionId);
        principals.set(request, actor);
      }
    } catch (error) {
      const code = error instanceof MemberError ? error.code : 'INVALID_SESSION';
      const responseStatus = error instanceof MemberError ? error.status : 401;
      return reply.code(responseStatus).type('application/problem+json').send({
        type: `urn:circleup:error:${responseStatus}`, status: responseStatus, code,
        title: 'Member authentication required', requestId: request.id,
      });
    }
  });
}
```

`WeakMap<FastifyRequest, Actor>` associates a verified actor with this request without accepting identity from the body or a caller header. Fastify’s preHandler hook runs before the route handler. OPTIONS is CORS preflight, so it has no bearer requirement. Probes are outside /v1 and remain usable without a member credential. Startup awaits key loading and configuration validation; a bad trust configuration fails startup.

[PublicActorVerifier](../../../packages/member-auth/server.ts) is the existing A04 verifier extracted into a shared module, re-exported from Realtime for compatibility. It uses jose verification and trusted issuer/audience/key ID, then returns verified user/session/expiry/email. It does not share Identity’s private signing key or database. Client-side token decoding only supplies display labels. In real mode local-1/local-admin are rejected, member tokens never grant admin rights; A06 separately verifies elevated policy credentials, and Groups age eligibility requires the real Identity RPC rather than the local age fixture.

## Location cleanup and membership revision

[Actual Location source](../../../services/location/src/routes.ts)

```ts
async function cleanup(db: pg.Pool | pg.PoolClient) {
  if (db instanceof pg.Pool) {
    const client = await db.connect();
    try { await client.query('BEGIN'); await cleanup(client); await client.query('COMMIT'); }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    return;
  }
  const affected = producerEnabled() ? (await db.query(
    `SELECT gid FROM location_shares WHERE NOT stopped AND ends<=clock_timestamp()
     UNION SELECT s.gid FROM location_points p JOIN location_shares s ON s.id=p.share WHERE p.expires<=clock_timestamp()
     UNION SELECT gid FROM location_pins WHERE expires<=clock_timestamp()`,
  )).rows : [];
  await db.query(
    'UPDATE location_shares SET stopped=true WHERE NOT stopped AND ends<=clock_timestamp()',
  );
  await db.query(
    'DELETE FROM location_points WHERE expires<=clock_timestamp() OR share IN (SELECT id FROM location_shares WHERE stopped)',
  );
  await db.query('DELETE FROM location_pins WHERE expires<=clock_timestamp()');
  for (const row of affected) await queueGroupChange(db, 'location', row.gid);
}
```

Cleanup receives either a connection pool or an already reserved transaction client. A pool call reserves one client and wraps the entire cleanup in BEGIN/COMMIT. A recursive call on that client performs the work without opening another transaction. Collect affected group IDs before deleting expired data, then enqueue their invalidations on the same connection. UNION removes duplicate group IDs. This preserves both cleanup and event together; a failed event insert rolls the cleanup back, while snapshots still filter expired data immediately.

[Actual Groups source](../../../services/groups/src/actions.ts)

```ts
async function bump(db: PoolClient, id: string, userId: string, action: 'joined' | 'removed' | 'left' | 'transferred') {
  const result = await db.query(
    'UPDATE groups SET membership_revision=membership_revision+1,updated_at=now() WHERE id=$1 RETURNING membership_revision',
    [id],
  );
  await queueGroupChange(db, 'groups', id, { userId, action, revision: Number(result.rows[0].membership_revision) });
}
```

The returned membership_revision is converted from PostgreSQL bigint representation to a number for the approved event contract. The caller holds the group lock, so joins/removals/transfers advance a serialized revision and enqueue before that same transaction commits. Real member joins use Identity eligibility; no synthetic age is substituted.

## 8. Apply migrations explicitly

[Actual source](../../../packages/events/domain-migrate.ts)

```ts
export async function migrateDomain(pool: Pool, source: Producer): Promise<void> {
  const directory = process.env[`${source.toUpperCase()}_MIGRATIONS_DIR`] ?? `services/${source}/migrations`;
  const ledger = source === 'groups' ? 'groups_schema_migrations' : 'location_schema_migrations';
  const probes: Record<number, string> = source === 'groups' ? {
    1: 'SELECT g.id,m.user_id,p.min_size FROM groups g,memberships m,group_policy p LIMIT 0',
    2: 'SELECT id,token_hash,decision FROM group_invites LIMIT 0',
    3: 'SELECT p.revision,h.policy_values FROM group_policy p,group_policy_history h LIMIT 0',
    4: 'SELECT id,lease_token,next_attempt_at FROM group_event_outbox LIMIT 0',
  } : {
    1: 'SELECT s.id,p.position,r.fingerprint,a.settings,o.payload FROM location_shares s,location_pins p,location_requests r,location_audit a,location_outbox o LIMIT 0',
    3: 'SELECT id,lease_token,next_attempt_at FROM location_event_outbox LIMIT 0',
  };
  const markers = source === 'groups' ? { 1: 'groups', 2: 'group_invites', 3: 'group_policy_history', 4: 'group_event_outbox' }
    : { 1: 'location_shares', 3: 'location_event_outbox' };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const expected = process.env[`${source.toUpperCase()}_DATABASE_NAME`] ?? `circleup_${source}`;
    if ((await client.query('SELECT current_database() AS name')).rows[0].name !== expected) {
      throw new Error('Domain migration database does not match configured owner');
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [source + ':migrations']);
    await client.query(`CREATE TABLE IF NOT EXISTS ${ledger}(version integer PRIMARY KEY)`);
    for (const file of readdirSync(directory).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
      const version = Number(file.split('_')[0]);
      if ((await client.query(`SELECT version FROM ${ledger} WHERE version=$1`, [version])).rowCount) continue;
      const marker = markers[version as keyof typeof markers];
      const exists = marker && (await client.query('SELECT to_regclass($1) AS name', [marker])).rows[0].name;
      if (exists) await client.query(probes[version]);
      else {
        // Historical files own BEGIN/COMMIT; this runner supplies their enclosing atomic transaction.
        const sql = readFileSync(join(directory, file), 'utf8')
          .replace(/^\s*(?:--[^\n]*\n\s*)*BEGIN;/, '').replace(/COMMIT;\s*$/, '');
        await client.query(sql);
      }
      await client.query(`INSERT INTO ${ledger} VALUES($1)`, [version]);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
```

The runner checks current_database against the configured owner name (default circleup_groups or circleup_location), takes a transaction-scoped advisory lock, and records completed file versions in the owner ledger. For a pre-existing baseline, a table marker plus SELECT probes confirms the expected columns before adoption. Partial or mismatched schemas fail rather than being repaired speculatively. The historical files’ outer BEGIN/COMMIT are removed because the runner supplies one atomic enclosing transaction.

Groups adds migration 004 and Location adds 003. Location 002 still applies if no ledger version exists: it normalizes organization scope casing and can require an explicit conflict decision. Stop Location before that migration. The API does not migrate automatically. New tables require the owner migration role; runtime workers need only their service’s existing schema privileges.

## 9. Commands, packaging and troubleshooting

```powershell
pnpm groups:migrate
pnpm location:migrate
# Separate terminals after configuring each ignored env file:
pnpm groups:serve
pnpm location:serve
pnpm groups:publish
pnpm location:publish
pnpm realtime:groups
```

The existing Identity publisher and Realtime revocation consumer remain separate processes. Migrations finish successfully with an owner-specific message. Worker output reports healthy/retrying categories without raw payloads. If the map does not update, check API readiness, correct MEMBER_JWT labels, the real Identity eligibility target, publisher status, stream consumer status and Realtime membership/cache dependencies. Do not fix a missing provider by injecting local credentials into the member UI.

Groups/Location images include `server.mjs`, `publisher.mjs` and `migrate.mjs`; pass `groups` or `location` as the worker/migration argument. Realtime includes `group-feed.mjs`. Runtime schemas/proto/SQL are copied into the correct images. Deployment uses mTLS for Groups RPC and TLS for event/cache transport; local plaintext requires explicit non-production fixture flags. Actual A06 mTLS and APISIX acceptance is recorded in [lesson 11](11-live-revocation-and-tls.md); production rollout is separate.

## 10. Practice and explain it back

Exercise: trace pin P1 and event E1 through a failed first publish, retry and duplicate delivery. Predict whether the pin appears twice. Then find the exact code that prevents duplicate replay append. Extension: adding a new approved invalidation requires a schema decision, source mapping, transactional enqueue, consumer tests and synchronized learning excerpts. Interview questions: why does an outbox solve a two-provider commit problem? Why must ACK follow append? Why is a TypeScript interface insufficient to validate stream JSON?
