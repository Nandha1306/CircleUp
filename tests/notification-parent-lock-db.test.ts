import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { exportSPKI, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closePool, getPool } from '../services/notifications/src/db.js';
import { register } from '../services/notifications/src/routes.js';
import type { GuardianChecker } from '../services/notifications/src/parent-locks.js';
import { testTokens } from './helpers/identity-fixtures.js';

describe.skipIf(!process.env.CU059_TEST_URL)('parent notification locks on PostgreSQL', () => {
  const schema = 'parent_locks_' + randomUUID().replaceAll('-', '');
  const directory = mkdtempSync(join(tmpdir(), 'circleup-parent-locks-'));
  const active = new Set<string>();
  let app: ReturnType<typeof Fastify>;
  let signer: Awaited<ReturnType<typeof testTokens>>;

  const pairKey = (guardianId: string, childId: string) => guardianId + ':' + childId;
  const identity: GuardianChecker = {
    checkGuardian: async (guardianId, childId) => active.has(pairKey(guardianId, childId)),
  };

  beforeAll(async () => {
    const url = new URL(process.env.CU059_TEST_URL!);
    url.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', url.href);
    await getPool().query('CREATE SCHEMA ' + schema);
    const migrations = 'services/notifications/migrations/';
    for (const file of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
      await getPool().query(readFileSync(migrations + file, 'utf8'));
    }

    const pair = await generateKeyPair('ES256');
    signer = await testTokens(Date.now, pair);
    const keyFile = join(directory, 'identity.pem');
    writeFileSync(keyFile, await exportSPKI(pair.publicKey));
    vi.stubEnv('NOTIFICATIONS_PUBLIC_KEY_FILE', keyFile);
    vi.stubEnv('NOTIFICATIONS_TOKEN_ISSUER', signer.configuration.issuer);
    vi.stubEnv('NOTIFICATIONS_TOKEN_AUDIENCE', signer.configuration.audience);
    vi.stubEnv('NOTIFICATIONS_TOKEN_KEY_ID', signer.configuration.keyId);

    app = Fastify();
    register(app, { identity });
  });

  afterAll(async () => {
    await getPool().query('DROP SCHEMA ' + schema + ' CASCADE');
    await app?.close();
    await closePool();
    rmSync(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  async function call(member: string, method: 'GET' | 'PUT' | 'DELETE', path: string, payload?: object) {
    const token = await signer.tokens.issue({ accountId: member, sessionId: randomUUID(), email: 'person@example.invalid' });
    return app.inject({ method, url: path, headers: { authorization: 'Bearer ' + token }, payload });
  }

  async function waitForPendingLocks(childId: string, count: number) {
    const started = Date.now();
    while (Date.now() - started < 5_000) {
      const result = await getPool().query<{ count: number }>(
        `WITH wanted AS (
           SELECT hashtext('notifications:parent-lock:' || $1)::bigint AS key
         )
         SELECT count(*)::int AS count FROM pg_locks, wanted
         WHERE locktype='advisory' AND mode='ExclusiveLock' AND NOT granted
           AND classid=((wanted.key >> 32) & 4294967295)::oid
           AND objid=(wanted.key & 4294967295)::oid AND objsubid=1`,
        [childId],
      );
      if (result.rows[0].count >= count) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw Error('Timed out waiting for advisory lock requests');
  }

  async function blockChild(childId: string) {
    const db = await getPool().connect();
    await db.query('BEGIN');
    await db.query("SELECT pg_advisory_xact_lock(hashtext('notifications:parent-lock:' || $1))", [childId]);
    return async () => {
      await db.query('COMMIT');
      db.release();
    };
  }

  const lockPath = (child: string) => '/v1/notifications/children/' + child + '/parent-lock';

  it('lets only a current under-18 guardian add or remove their own lock', async () => {
    const child = randomUUID();
    const [parent, stranger] = [randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));

    expect((await call(stranger, 'PUT', lockPath(child))).statusCode).toBe(403);
    expect((await call(child, 'DELETE', lockPath(child))).statusCode).toBe(403);
    expect((await call(parent, 'PUT', lockPath(child))).statusCode).toBe(200);
    expect((await call(parent, 'PUT', lockPath(child))).statusCode).toBe(200);
    expect((await call(parent, 'DELETE', lockPath(child))).json()).toEqual({ enabledByMe: false, enabled: false });
    expect((await call(parent, 'DELETE', lockPath(child))).json()).toEqual({ enabledByMe: false, enabled: false });
  });

  it('turns email and push on without changing muted circles', async () => {
    const [child, parent, muted] = [randomUUID(), randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));
    await getPool().query(
      'INSERT INTO notification_preferences(user_id,email_enabled,push_enabled,muted_group_ids) VALUES($1,false,false,$2)',
      [child, [muted]],
    );

    expect((await call(parent, 'PUT', lockPath(child))).statusCode).toBe(200);
    const saved = await getPool().query(
      'SELECT email_enabled,push_enabled,muted_group_ids FROM notification_preferences WHERE user_id=$1',
      [child],
    );
    expect(saved.rows[0]).toEqual({ email_enabled: true, push_enabled: true, muted_group_ids: [muted] });
    expect((await call(child, 'GET', '/v1/notifications/preferences')).json()).toEqual({
      email: true, push: true, mutedGroupIds: [muted], lockedByParent: true,
    });
  });

  it("keeps another current parent's lock when one parent unlocks", async () => {
    const [child, first, second] = [randomUUID(), randomUUID(), randomUUID()];
    active.add(pairKey(first, child));
    active.add(pairKey(second, child));
    await call(first, 'PUT', lockPath(child));
    await call(second, 'PUT', lockPath(child));

    expect((await call(first, 'DELETE', lockPath(child))).json()).toEqual({ enabledByMe: false, enabled: true });
    expect((await call(child, 'GET', '/v1/notifications/preferences')).json().lockedByParent).toBe(true);
    const rows = await getPool().query('SELECT guardian_id FROM notification_parent_locks WHERE child_id=$1', [child]);
    expect(rows.rows.map(row => row.guardian_id)).toEqual([second]);
  });

  it('refuses direct channel-off writes but allows circle muting', async () => {
    const [child, parent, muted] = [randomUUID(), randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));
    await call(parent, 'PUT', lockPath(child));

    const refused = await call(child, 'PUT', '/v1/notifications/preferences', {
      email: false, push: true, mutedGroupIds: [muted],
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('PARENT_NOTIFICATION_LOCKED');
    const refusedPush = await call(child, 'PUT', '/v1/notifications/preferences', {
      email: true, push: false, mutedGroupIds: [muted],
    });
    expect(refusedPush.statusCode).toBe(403);
    const saved = await call(child, 'PUT', '/v1/notifications/preferences', {
      email: true, push: true, mutedGroupIds: [muted],
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual({ email: true, push: true, mutedGroupIds: [muted], lockedByParent: true });
  });

  it('stops a lock after Identity reports a withdrawn link and does not revive stale rows', async () => {
    const [child, parent] = [randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));
    await call(parent, 'PUT', lockPath(child));
    active.delete(pairKey(parent, child));

    const settings = await call(child, 'GET', '/v1/notifications/preferences');
    expect(settings.statusCode).toBe(200);
    expect(settings.json().lockedByParent).toBeUndefined();
    expect((await getPool().query('SELECT 1 FROM notification_parent_locks WHERE child_id=$1', [child])).rowCount).toBe(0);
    active.add(pairKey(parent, child));
    expect((await call(child, 'GET', '/v1/notifications/preferences')).json().lockedByParent).toBeUndefined();
  });

  it('clears a replaced guardian row while retaining another active guardian', async () => {
    const [child, oldParent, newParent] = [randomUUID(), randomUUID(), randomUUID()];
    active.add(pairKey(oldParent, child));
    active.add(pairKey(newParent, child));
    await call(oldParent, 'PUT', lockPath(child));
    await call(newParent, 'PUT', lockPath(child));
    active.delete(pairKey(oldParent, child));

    expect((await call(child, 'GET', '/v1/notifications/preferences')).json().lockedByParent).toBe(true);
    const rows = await getPool().query('SELECT guardian_id FROM notification_parent_locks WHERE child_id=$1', [child]);
    expect(rows.rows.map(row => row.guardian_id)).toEqual([newParent]);
    active.add(pairKey(oldParent, child));
    expect((await call(child, 'GET', '/v1/notifications/preferences')).json().lockedByParent).toBe(true);
    const afterRelink = await getPool().query('SELECT guardian_id FROM notification_parent_locks WHERE child_id=$1', [child]);
    expect(afterRelink.rows.map(row => row.guardian_id)).toEqual([newParent]);
  });

  it('stops enforcing a lock when Identity reports the teen has turned 18', async () => {
    const [child, parent] = [randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));
    await call(parent, 'PUT', lockPath(child));
    // CheckGuardian returns false for both an ended link and an adult child.
    active.delete(pairKey(parent, child));

    const saved = await call(child, 'GET', '/v1/notifications/preferences');
    expect(saved.statusCode).toBe(200);
    expect(saved.json().lockedByParent).toBeUndefined();
    expect((await call(child, 'PUT', '/v1/notifications/preferences', {
      email: false, push: false, mutedGroupIds: [],
    })).statusCode).toBe(200);
  });

  it('fails closed and preserves the lock row when Identity cannot answer', async () => {
    const [child, parent] = [randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));
    await call(parent, 'PUT', lockPath(child));
    const unavailableApp = Fastify();
    register(unavailableApp, { identity: { checkGuardian: async () => { throw Error('offline'); } } });
    const token = await signer.tokens.issue({ accountId: child, sessionId: randomUUID(), email: 'person@example.invalid' });
    const result = await unavailableApp.inject({
      url: '/v1/notifications/preferences',
      headers: { authorization: 'Bearer ' + token },
    });
    expect(result.statusCode).toBe(503);
    expect((await getPool().query('SELECT 1 FROM notification_parent_locks WHERE child_id=$1', [child])).rowCount).toBe(1);
    const parentToken = await signer.tokens.issue({ accountId: parent, sessionId: randomUUID(), email: 'person@example.invalid' });
    expect((await unavailableApp.inject({
      method: 'PUT', url: lockPath(randomUUID()), headers: { authorization: 'Bearer ' + parentToken },
    })).statusCode).toBe(503);
    expect((await unavailableApp.inject({
      method: 'DELETE', url: lockPath(child), headers: { authorization: 'Bearer ' + parentToken },
    })).statusCode).toBe(503);
    expect((await getPool().query('SELECT 1 FROM notification_parent_locks WHERE child_id=$1', [child])).rowCount).toBe(1);
    await unavailableApp.close();
  });

  it('serializes the parent lock before a simultaneous channel-off save', async () => {
    const [child, parent] = [randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));
    let release: (() => Promise<void>) | undefined = await blockChild(child);
    let first!: ReturnType<typeof call>;
    let second!: ReturnType<typeof call>;
    try {
      first = call(parent, 'PUT', lockPath(child));
      await waitForPendingLocks(child, 1);
      second = call(child, 'PUT', '/v1/notifications/preferences', {
        email: false, push: true, mutedGroupIds: [],
      });
      await waitForPendingLocks(child, 2);
      await release();
      release = undefined;
    } finally {
      await release?.();
    }
    const results = await Promise.all([first, second]);

    expect(results[0].statusCode).toBe(200);
    expect(results[1].statusCode).toBe(403);
    const final = await getPool().query(
      `SELECT p.email_enabled,p.push_enabled,
         EXISTS(SELECT 1 FROM notification_parent_locks l WHERE l.child_id=p.user_id) AS locked
       FROM notification_preferences p WHERE p.user_id=$1`,
      [child],
    );
    expect(final.rows[0]).toEqual({ email_enabled: true, push_enabled: true, locked: true });
  });

  it('keeps channels enabled when an off save wins the race before the lock', async () => {
    const [child, parent] = [randomUUID(), randomUUID()];
    active.add(pairKey(parent, child));
    let release: (() => Promise<void>) | undefined = await blockChild(child);
    let first!: ReturnType<typeof call>;
    let second!: ReturnType<typeof call>;
    try {
      first = call(child, 'PUT', '/v1/notifications/preferences', {
        email: false, push: false, mutedGroupIds: [],
      });
      await waitForPendingLocks(child, 1);
      second = call(parent, 'PUT', lockPath(child));
      await waitForPendingLocks(child, 2);
      await release();
      release = undefined;
    } finally {
      await release?.();
    }
    const results = await Promise.all([first, second]);

    expect(results.map(result => result.statusCode)).toEqual([200, 200]);
    const final = await getPool().query(
      `SELECT email_enabled,push_enabled,
         EXISTS(SELECT 1 FROM notification_parent_locks l WHERE l.child_id=p.user_id) AS locked
       FROM notification_preferences p WHERE p.user_id=$1`,
      [child],
    );
    expect(final.rows[0]).toEqual({ email_enabled: true, push_enabled: true, locked: true });
  });
});
