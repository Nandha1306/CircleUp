import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { importPKCS8, importSPKI } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { installMembers } from '../packages/member-auth/requests.js';
import { SessionStatusClient } from '../packages/member-auth/session-status.js';
import { AccessTokens } from '../services/identity/src/sessions/tokens.js';
import { startPhotoRpc } from '../services/admin/src/photo-rpc.js';
import { recordMessageAccess } from '../services/admin/src/message-reports.js';
import { createReport, decideReport, listAudit, listReports } from '../services/admin/src/reports.js';
import { GrpcMessageReports } from '../services/groups/src/message-reports-grpc.js';
import { messageReportRoutes } from '../services/groups/src/message-reports.js';
import { getPool } from '../services/groups/src/db.js';
import { testCertificates } from './helpers/identity-fixtures.js';

const url = process.env.MESSAGE_REPORT_TEST_URL;
describe.skipIf(!url)('P2 real database, signed admin HTTP and mTLS report gate', () => {
  const suffix = randomUUID().replaceAll('-', '');
  const groupSchema = 'p2_groups_' + suffix;
  const adminSchema = 'p2_admin_' + suffix;
  const adminId = randomUUID(), reporter = randomUUID(), groupId = randomUUID();
  let db: pg.Pool, adminDb: pg.Pool, app: FastifyInstance;
  let rpc: Awaited<ReturnType<typeof startPhotoRpc>>;
  let trusted: GrpcMessageReports, untrusted: GrpcMessageReports;
  let token: string, otherToken: string, memberToken: string;

  beforeAll(async () => {
    if (!/^\/pavi_message_reports_test_[a-z0-9_]+$/.test(new URL(url!).pathname)) throw Error('Disposable P2 database required');
    const grouped = new URL(url!);
    grouped.searchParams.set('options', '-c search_path=' + groupSchema);
    vi.stubEnv('DATABASE_URL', grouped.href);
    vi.stubEnv('GROUP_EVENTS_ENABLED', '1');
    db = getPool();
    adminDb = new pg.Pool({ connectionString: url, options: '-c search_path=' + adminSchema });
    for (const [pool, schema, service] of [[db, groupSchema, 'groups'], [adminDb, adminSchema, 'admin']] as const) {
      await pool.query('CREATE SCHEMA ' + schema);
      for (const file of readdirSync('services/' + service + '/migrations').filter(name => name.endsWith('.sql')).sort()) {
        await pool.query(readFileSync('services/' + service + '/migrations/' + file, 'utf8'));
      }
    }
    mkdirSync('.tmp', { recursive: true });
    const directory = mkdtempSync(resolve('.tmp/p2-mtls-'));
    const certificates = testCertificates();
    const clientDirectory = join(directory, 'groups'); mkdirSync(clientDirectory);
    const otherDirectory = join(directory, 'other'); mkdirSync(otherDirectory);
    for (const [dir, identity] of [[directory, 'server'], [clientDirectory, 'groups'], [otherDirectory, 'other']]) {
      writeFileSync(join(dir, 'ca.pem'), certificates.read('ca.pem'));
      writeFileSync(join(dir, 'cert.pem'), certificates.read(identity + '.pem'));
      writeFileSync(join(dir, 'key.pem'), certificates.read(identity + '-key.pem'));
    }
    vi.stubEnv('ADMIN_PHOTO_PREVIEW_TLS_DIR', directory);
    vi.stubEnv('ADMIN_PHOTO_PREVIEW_CLIENT_FINGERPRINTS', '');
    vi.stubEnv('ADMIN_MESSAGE_REPORT_CLIENT_FINGERPRINTS', certificates.groupsFingerprint);
    vi.stubEnv('CIRCLEUP_LOCAL', '1');
    rpc = await startPhotoRpc(async () => false, 0, access => recordMessageAccess(adminDb, access));
    trusted = new GrpcMessageReports('localhost:' + rpc.port, clientDirectory);
    untrusted = new GrpcMessageReports('localhost:' + rpc.port, otherDirectory);
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const publicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    writeFileSync(join(directory, 'public.pem'), publicPem);
    vi.stubEnv('MEMBER_JWT_PUBLIC_KEY_FILE', join(directory, 'public.pem'));
    vi.stubEnv('MEMBER_JWT_ISSUER', 'p2-test'); vi.stubEnv('MEMBER_JWT_AUDIENCE', 'p2-api'); vi.stubEnv('MEMBER_JWT_KEY_ID', 'p2-key');
    vi.stubEnv('MEMBER_IDENTITY_TLS_DIR', clientDirectory);
    // Identity availability is a synthetic boundary; token verification and Admin mTLS are real.
    vi.spyOn(SessionStatusClient.prototype, 'ready').mockResolvedValue();
    vi.spyOn(SessionStatusClient.prototype, 'check').mockResolvedValue();
    const tokens = new AccessTokens({
      privateKey: await importPKCS8(pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), 'ES256'),
      publicKey: await importSPKI(publicPem, 'ES256'), issuer: 'p2-test', audience: 'p2-api', keyId: 'p2-key',
    });
    const identity = { accountId: adminId, sessionId: randomUUID(), email: 'synthetic.admin@example.test' };
    token = await tokens.issueAdmin(identity, [{ domain: 'reports', type: 'global' }]);
    otherToken = await tokens.issueAdmin(identity, [{ domain: 'groups', type: 'global' }]);
    memberToken = await tokens.issue(identity);
    app = Fastify(); installMembers(app); messageReportRoutes(app, { gate: trusted });
    await db.query("INSERT INTO groups(id,name,region) VALUES($1,'Synthetic P2','IN')", [groupId]);
  }, 30_000);

  afterAll(async () => {
    await app?.close(); trusted?.close(); untrusted?.close(); rpc?.server.forceShutdown();
    if (db) { await db.query('DROP SCHEMA ' + groupSchema + ' CASCADE'); await db.end(); }
    if (adminDb) { await adminDb.query('DROP SCHEMA ' + adminSchema + ' CASCADE'); await adminDb.end(); }
    vi.restoreAllMocks(); vi.unstubAllEnvs();
  });

  async function fixture(open = true) {
    const messageId = randomUUID();
    await db.query('INSERT INTO group_messages(id,group_id,sender_id,body,request_key) VALUES($1,$2,$3,$4,$5)',
      [messageId, groupId, randomUUID(), 'Synthetic reported message', randomUUID()]);
    const report = await createReport(adminDb, reporter, randomUUID(), { targetType: 'message', targetId: messageId, reason: 'Synthetic report' });
    if (!open) await decideReport(adminDb, adminId, report.id, randomUUID(), { decision: 'dismissed', reason: 'Synthetic closed control' });
    return { messageId, report };
  }
  const request = (messageId: string, operation = 'preview', credential = token, reason = 'Synthetic removal') => app.inject({
    method: operation === 'preview' ? 'GET' : 'POST', url: '/v1/admin/messages/' + messageId + '/' + operation,
    ...(credential ? { headers: { authorization: 'Bearer ' + credential } } : {}),
    ...(operation === 'remove' ? { payload: { reason } } : {}),
  });

  it('denies missing, forged, member and insufficient-permission credentials without auditing', async () => {
    const { messageId } = await fixture();
    for (const credential of ['', 'forged', memberToken, otherToken]) {
      for (const operation of ['preview', 'remove']) {
        expect((await request(messageId, operation, credential)).statusCode)
          .toBe(credential ? 403 : 401);
      }
    }
    expect((await adminDb.query('SELECT * FROM message_actions WHERE message_id=$1', [messageId])).rowCount).toBe(0);
  });
  it('denies closed reports and unrelated targets for read and removal', async () => {
    const { messageId } = await fixture(false);
    expect((await request(messageId)).statusCode).toBe(404);
    expect((await request(messageId, 'remove')).statusCode).toBe(404);
    expect(await trusted.record(adminId, randomUUID(), 'preview')).toBe(false);
  });
  it('audits every allowed preview and keeps reporter identity and sender identifiers out of responses', async () => {
    const { messageId } = await fixture();
    for (let i = 0; i < 2; i++) {
      const reply = await request(messageId);
      expect(reply.statusCode).toBe(200);
      expect(reply.headers['cache-control']).toContain('no-store');
      expect(Object.keys(reply.json()).sort()).toEqual(['body','createdAt','id']);
    }
    expect((await adminDb.query('SELECT * FROM message_actions WHERE message_id=$1', [messageId])).rowCount).toBe(2);
    expect(JSON.stringify(await listReports(adminDb, {}))).not.toContain(reporter);
    expect(JSON.stringify(await listAudit(adminDb, {}))).not.toContain(reporter);
  });
  it('removes once, emits chat.changed once, tolerates retries, then closes through the existing decision contract', async () => {
    const { messageId, report } = await fixture();
    expect((await request(messageId, 'remove')).statusCode).toBe(204);
    expect((await request(messageId, 'remove')).statusCode).toBe(204);
    expect((await db.query('SELECT * FROM group_messages WHERE id=$1', [messageId])).rowCount).toBe(0);
    expect((await db.query("SELECT * FROM group_event_outbox WHERE payload->>'type'='chat.changed'")).rowCount).toBe(1);
    await decideReport(adminDb, adminId, report.id, randomUUID(), { decision: 'resolved', reason: 'Synthetic removal' });
    expect((await request(messageId, 'remove')).statusCode).toBe(204);
    expect((await request(messageId)).statusCode).toBe(404);
  });
  it('rejects blank reasons and a non-allowlisted workload without deleting content', async () => {
    const { messageId } = await fixture();
    expect((await request(messageId, 'remove', token, ' ')).statusCode).toBe(400);
    await expect(untrusted.record(adminId, messageId, 'preview')).rejects.toThrow('Report status unavailable');
    expect((await db.query('SELECT * FROM group_messages WHERE id=$1', [messageId])).rowCount).toBe(1);
  });
  it('fails closed during a report dependency outage and recovers through the audited gate', async () => {
    const { messageId } = await fixture();
    const record = vi.spyOn(trusted, 'record').mockRejectedValueOnce(Error('Synthetic Admin outage'));
    expect((await request(messageId)).statusCode).toBe(503);
    expect((await adminDb.query('SELECT * FROM message_actions WHERE message_id=$1', [messageId])).rowCount).toBe(0);
    expect((await request(messageId)).statusCode).toBe(200);
    expect(record).toHaveBeenCalledTimes(2);
    record.mockRestore();
  });
});
