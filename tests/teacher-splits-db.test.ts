import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as grpc from '@grpc/grpc-js';
import Fastify from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { localCertificates } from '../scripts/local/certificates.js';
import { migrateExpenses } from '../services/expenses/src/migrate.js';
import { register } from '../services/expenses/src/routes.js';
import { EligibilityService } from '../services/identity/src/eligibility/service.js';
import { startEligibility } from '../services/identity/src/eligibility/server.js';

const database = process.env.GROUPS_TEST_URL ?? process.env.EXPENSES_TEST_URL;
const teacher = randomUUID();
const studentA = randomUUID();
const studentB = randomUUID();
const outsider = randomUUID();
const school = randomUUID();
const ordinary = randomUUID();
let teacherGranted = true;

describe.skipIf(!database)('teacher splits through Groups mTLS and PostgreSQL', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const groupSchema = 'school_' + suffix;
  const expenseSchema = 'split_' + suffix;
  let admin: pg.Pool;
  let groups: pg.Pool;
  let expenses: pg.Pool;
  let app: ReturnType<typeof Fastify>;
  let membership: Awaited<ReturnType<typeof import('../services/groups/src/membership.js')['startMembership']>>;
  let identity: Awaited<ReturnType<typeof startEligibility>>;
  let directory: string;
  let actor = teacher;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: database });
    await admin.query(`CREATE SCHEMA ${groupSchema}; CREATE SCHEMA ${expenseSchema}`);
    const url = new URL(database!);
    url.searchParams.set('options', '-c search_path=' + groupSchema);
    vi.stubEnv('DATABASE_URL', url.href);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    const { getPool } = await import('../services/groups/src/db.js');
    groups = getPool();
    expenses = new pg.Pool({ connectionString: database, options: '-c search_path=' + expenseSchema });
    for (const file of readdirSync('services/groups/migrations').filter(f => f.endsWith('.sql')).sort()) {
      await groups.query(readFileSync('services/groups/migrations/' + file, 'utf8'));
    }
    await migrateExpenses(expenses);
    await groups.query(
      "INSERT INTO groups(id,name,region,currency,is_school) VALUES($1,'Class','IN','INR',true),($2,'Club','IN','INR',false)",
      [school, ordinary],
    );
    await groups.query(
      "INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'owner'),($1,$3,'member'),($1,$4,'member'),($1,$5,'member'),($6,$2,'owner'),($6,$3,'member'),($6,$4,'member')",
      [school, studentA, teacher, studentB, outsider, ordinary],
    );
    // Teacher is a member, and only the two accepted email recipients are students.
    await groups.query(
      "INSERT INTO group_invites(group_id,channel,recipient,token_hash,decision,decided_by) VALUES($1,'email','a@example.test','a','accept',$2),($1,'email','b@example.test','b','accept',$3),($1,'email','teacher@example.test','t','accept',$4),($1,'email','pending@example.test','p',NULL,NULL)",
      [school, studentA, studentB, teacher],
    );
    mkdirSync(resolve('.tmp'), { recursive: true });
    directory = mkdtempSync(resolve('.tmp/teacher-splits-'));
    const cert = localCertificates(directory);
    const serverDir = join(directory, 'server');
    const clientDir = join(directory, 'client');
    mkdirSync(serverDir);
    mkdirSync(clientDir);
    for (const [target, source] of [['ca.pem','ca.pem'], ['key.pem','server-key.pem'], ['cert.pem','server.pem']]) {
      writeFileSync(join(serverDir, target), cert.read(source));
    }
    for (const [target, source] of [['ca.pem','ca.pem'], ['key.pem','groups-key.pem'], ['cert.pem','groups.pem']]) {
      writeFileSync(join(clientDir, target), cert.read(source));
    }
    vi.stubEnv('GROUPS_IDENTITY_TARGET', 'localhost:1');
    vi.stubEnv('GROUPS_IDENTITY_TLS_DIR', clientDir);
    vi.stubEnv('GROUPS_MEMBERSHIP_TLS_DIR', serverDir);
    vi.stubEnv('GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS', cert.groupsFingerprint);
    vi.stubEnv('GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS', cert.groupsFingerprint);
    vi.stubEnv('EXPENSES_GROUPS_TLS_DIR', clientDir);
    identity = await startEligibility(new EligibilityService({ findBirthDate: async () => '2000-01-01', findRegion: async () => 'IN' }), {
      host: '127.0.0.1', port: 0, allowedClientFingerprint: cert.groupsFingerprint,
      credentials: grpc.ServerCredentials.createSsl(cert.read('ca.pem'), [{
        private_key: cert.read('server-key.pem'), cert_chain: cert.read('server.pem'),
      }], true),
      profiles: {
        isTeacher: async id => id === teacher && teacherGranted,
        displayNames: async ids => ids.map(id => ({ id, displayName: 'Student ' + id.slice(0, 4) })),
      },
    });
    vi.stubEnv('GROUPS_IDENTITY_TARGET', 'localhost:' + identity.port);
    const { startMembership } = await import('../services/groups/src/membership.js');
    membership = await startMembership(0);
    vi.stubEnv('EXPENSES_GROUPS_TARGET', 'localhost:' + membership.port);
    app = Fastify();
    register(app, { pool: expenses, authenticate: () => actor });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    membership?.server.forceShutdown();
    identity?.server.forceShutdown();
    await groups?.end();
    await expenses?.end();
    if (admin) {
      try { await admin.query(`DROP SCHEMA IF EXISTS ${groupSchema} CASCADE; DROP SCHEMA IF EXISTS ${expenseSchema} CASCADE`); }
      finally { await admin.end(); }
    }
    if (directory) rmSync(directory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  function context(group = school) {
    return app.inject({ method: 'GET', url: `/v1/groups/${group}/teacher-splits/context` });
  }
  const input = {
    description: 'Class supplies', payerId: teacher, totalMinor: '1001',
    split: { mode: 'equal', userIds: [studentA, studentB] },
  };
  function post(key: string, payload: object = input, ordinaryExpense = false) {
    return app.inject({
      method: 'POST', url: `/v1/groups/${school}/${ordinaryExpense ? 'expenses' : 'teacher-splits'}`,
      headers: { 'idempotency-key': key }, payload,
    });
  }

  it('authorizes a current non-owner teacher and records exact, retry-safe splits', async () => {
    const response = await context();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().students.map((s: { userId: string }) => s.userId).sort()).toEqual([studentA, studentB].sort());
    const key = randomUUID();
    const writes = await Promise.all([post(key), post(key)]);
    expect(writes.map(r => r.statusCode)).toEqual([201, 201]);
    expect(writes[0].json().id).toBe(writes[1].json().id);
    expect(writes[0].json().shares.map((s: { amountMinor: string }) => BigInt(s.amountMinor)).reduce((a: bigint, b: bigint) => a + b, 0n)).toBe(1001n);
    expect((await post(key, input, true)).statusCode).toBe(409);
    const fixed = await post(randomUUID(), {
      ...input, split: { mode: 'fixed', shares: [
        { userId: studentA, amountMinor: '400' }, { userId: studentB, amountMinor: '601' },
      ] },
    });
    expect(fixed.statusCode).toBe(201);
    const { rows } = await expenses.query('SELECT count(*)::int AS n FROM expense_event_outbox');
    expect(rows[0].n).toBe(2);
  });

  it('rejects ordinary groups, nonteachers, invalid shares and revoked access on replay', async () => {
    const ordinaryContext = await context(ordinary);
    expect(ordinaryContext.statusCode, ordinaryContext.body).toBe(403);
    actor = studentA;
    expect((await context()).statusCode).toBe(403);
    actor = outsider;
    expect((await context()).statusCode).toBe(403);
    actor = teacher;
    expect((await post(randomUUID(), { ...input, split: { mode: 'equal', userIds: [outsider] } })).statusCode).toBe(403);
    expect((await post(randomUUID(), { ...input, split: { mode: 'percent', shares: [{ userId: studentA, basisPoints: 10000 }] } })).statusCode).toBe(400);
    expect((await post(randomUUID(), { ...input, split: { mode: 'fixed', shares: [{ userId: studentA, amountMinor: '1' }] } })).statusCode).toBe(400);
    const key = randomUUID();
    expect((await post(key)).statusCode).toBe(201);
    teacherGranted = false;
    try { expect((await post(key)).statusCode).toBe(403); }
    finally { teacherGranted = true; }
    await groups.query("UPDATE memberships SET status='left' WHERE group_id=$1 AND user_id=$2", [school, studentA]);
    expect((await post(key)).statusCode).toBe(403);
    await groups.query("UPDATE groups SET is_disabled=true WHERE id=$1", [school]);
    expect((await context()).statusCode).toBe(403);
  });
});
