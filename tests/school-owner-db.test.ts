import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const url = process.env.SCHOOL_OWNER_TEST_URL;
const teacher = '11111111-1111-4111-8111-111111111111';
const student = '44444444-4444-4444-8444-444444444444';
const adult = '22222222-2222-4222-8222-222222222222';

describe.skipIf(!url)('F4 school ownership on disposable PostgreSQL', () => {
  const schema = 'school_owner_' + randomUUID().replaceAll('-', '');
  let db: Pool;
  let app: FastifyInstance;
  let erase: (pool: Pool, userId: string) => Promise<void>;

  beforeAll(async () => {
    if (!/^\/pavi_(?:phone_push|school_owner)_test_[a-z0-9_]+$/.test(new URL(url!).pathname)) {
      throw Error('Disposable Pavi test database required');
    }
    const isolated = new URL(url!);
    isolated.searchParams.set('options', '-c search_path=' + schema);
    vi.stubEnv('DATABASE_URL', isolated.href);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', '');
    vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
    vi.resetModules();
    const { getPool } = await import('../services/groups/src/db.js');
    db = getPool();
    await db.query('CREATE SCHEMA ' + schema);
    const directory = 'services/groups/migrations/';
    for (const file of readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) {
      await db.query(readFileSync(directory + file, 'utf8'));
    }
    const { createService } = await import('../packages/server/index.js');
    const { register } = await import('../services/groups/src/routes.js');
    erase = (await import('../services/groups/src/erasure.js')).eraseMember;
    app = createService('groups', register);
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.query('DROP SCHEMA ' + schema + ' CASCADE');
      await db.end();
    }
    vi.unstubAllEnvs();
  });

  async function circle(school: boolean) {
    const id = randomUUID();
    await db.query("INSERT INTO groups(id,name,region,is_school) VALUES($1,'Synthetic class','IN',$2)", [id, school]);
    await db.query(`INSERT INTO memberships(group_id,user_id,role,status,joined_at) VALUES
      ($1,$2,'owner','active',now()-interval '3 days'),
      ($1,$3,'member','active',now()-interval '2 days'),
      ($1,$4,'member','active',now()-interval '1 day')`, [id, teacher, student, adult]);
    return id;
  }

  it('rejects class transfer to a student or adult without changing ownership', async () => {
    const id = await circle(true);
    const before = (await db.query('SELECT membership_revision FROM groups WHERE id=$1', [id])).rows;
    for (const target of [student, adult]) {
      const reply = await app.inject({
        method: 'PUT', url: '/v1/groups/' + id + '/owner',
        headers: { authorization: 'Bearer local-1' }, payload: { newOwnerId: target },
      });
      expect(reply.statusCode).toBe(403);
    }
    expect((await db.query("SELECT user_id FROM memberships WHERE group_id=$1 AND role='owner'", [id])).rows)
      .toEqual([{ user_id: teacher }]);
    expect((await db.query('SELECT membership_revision FROM groups WHERE id=$1', [id])).rows).toEqual(before);
  });

  it('preserves ordinary-circle transfers', async () => {
    const id = await circle(false);
    const reply = await app.inject({
      method: 'PUT', url: '/v1/groups/' + id + '/owner',
      headers: { authorization: 'Bearer local-1' }, payload: { newOwnerId: adult },
    });
    expect(reply.statusCode).toBe(200);
    expect((await db.query("SELECT user_id FROM memberships WHERE group_id=$1 AND role='owner'", [id])).rows)
      .toEqual([{ user_id: adult }]);
  });

  it('closes classes on owner erasure without promoting their oldest student; ordinary succession survives', async () => {
    const school = await circle(true);
    const ordinary = await circle(false);
    await erase(db, teacher);
    expect((await db.query('SELECT is_disabled FROM groups WHERE id=$1', [school])).rows)
      .toEqual([{ is_disabled: true }]);
    expect((await db.query("SELECT user_id FROM memberships WHERE group_id=$1 AND role='owner'", [school])).rows)
      .toEqual([]);
    expect((await db.query("SELECT role FROM memberships WHERE group_id=$1 AND user_id=$2", [school, student])).rows)
      .toEqual([{ role: 'member' }]);
    expect((await db.query('SELECT is_disabled FROM groups WHERE id=$1', [ordinary])).rows)
      .toEqual([{ is_disabled: false }]);
    expect((await db.query("SELECT user_id FROM memberships WHERE group_id=$1 AND role='owner'", [ordinary])).rows)
      .toEqual([{ user_id: student }]);
    await erase(db, teacher);
    expect((await db.query('SELECT is_disabled FROM groups WHERE id=$1', [school])).rows)
      .toEqual([{ is_disabled: true }]);
  });

  it('does not close a class when an ordinary member is erased', async () => {
    const id = await circle(true);
    await erase(db, adult);
    expect((await db.query('SELECT is_disabled FROM groups WHERE id=$1', [id])).rows)
      .toEqual([{ is_disabled: false }]);
    expect((await db.query("SELECT user_id FROM memberships WHERE group_id=$1 AND role='owner'", [id])).rows)
      .toEqual([{ user_id: teacher }]);
  });
});
