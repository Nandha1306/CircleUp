// Only run against fresh, disposable loopback stores. No production credentials.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import Redis from 'ioredis';
import { generateKeyPair, exportSPKI } from 'jose';
import { testTokens } from '../helpers/identity-fixtures.ts';
import { getPool, checkDatabaseReady } from '../../services/notifications/src/db.ts';
import { register } from '../../services/notifications/src/routes.ts';
import { entries, validate, runStreamDelivery } from '../../services/notifications/src/stream.ts';
import { consumer } from '../../services/notifications/src/consumer.ts';
import { processOne, localMailbox } from '../../services/notifications/src/delivery.ts';

const { DATABASE_URL, NI_TEST_STREAM } = process.env;
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(new URL(DATABASE_URL).hostname, '127.0.0.1');
assert.equal(new URL(DATABASE_URL).pathname, '/ni_test');
assert.equal(new URL(NI_TEST_STREAM).hostname, '127.0.0.1');
const pg = getPool();
const redis = new Redis(NI_TEST_STREAM);
const app = Fastify();
const pair = await generateKeyPair('ES256');
const { tokens, configuration: c } = await testTokens(Date.now, pair);
const file = join(tmpdir(), randomUUID() + '.pem');
writeFileSync(file, await exportSPKI(c.publicKey), { flag: 'wx' });

Object.assign(process.env, {
  NOTIFICATIONS_PUBLIC_KEY_FILE: file,
  NOTIFICATIONS_TOKEN_ISSUER: c.issuer,
  NOTIFICATIONS_TOKEN_AUDIENCE: c.audience,
  NOTIFICATIONS_TOKEN_KEY_ID: c.keyId,
  EVENTS_LOCAL_FIXTURE: '1',
});

register(app);
const stream = 'groups.events';
const group = 'notifications-delivery-v1';
const stop = AbortSignal.timeout(15000);
const reader = entries(NI_TEST_STREAM, 'test', stop);

try {
  assert.equal(await redis.dbsize(), 0);
  await assert.rejects(checkDatabaseReady());

  for (const migration of [
    '001_notification_foundation',
    '002_delivery',
    '005_arrival_event_id',
    '005_poll_inbox',
    '006_payment_reminders',
    '007_browser_push',
    '009_parent_notification_locks',
  ]) {
    await pg.query(readFileSync('services/notifications/migrations/' + migration + '.sql', 'utf8'));
  }

  await checkDatabaseReady();
  const member = randomUUID();

  const issue = (accountId, signer = tokens) =>
    signer.issue({ accountId, sessionId: randomUUID(), email: 'member@example.invalid' });

  const owner = await issue(member);
  const other = await issue(randomUUID());

  const request = (token, path = '', payload) =>
    app.inject({
      url: '/v1/notifications' + path,
      method: path ? 'PUT' : 'GET',
      payload,
      headers: token ? { authorization: 'Bearer ' + token } : {},
    });

  for (const invalid of [
    undefined,
    'malformed',
    await issue(member, (await testTokens()).tokens),
    await issue(member, (await testTokens(() => Date.now() - 3600000, cWithoutClock())).tokens),
  ]) {
    assert.equal((await request(invalid)).statusCode, 401);
  }

  function cWithoutClock() {
    return { privateKey: c.privateKey, publicKey: c.publicKey, keyId: c.keyId };
  }

  for (const override of [{ audience: 'wrong' }, { issuer: 'wrong' }, { keyId: 'wrong' }]) {
    const signer = await testTokens(Date.now, { ...cWithoutClock(), ...override });
    assert.equal((await request(await issue(member, signer.tokens))).statusCode, 401);
  }

  const prefs = { email: true, push: false, mutedGroupIds: [] };
  assert.deepEqual((await request(owner, '/preferences', prefs)).json(), prefs);

  const web = {
    platform: 'web',
    webPush: { endpoint: 'https://fcm.googleapis.com/fcm/send/fixture', auth: 'fixture', p256dh: 'fixture' },
  };

  assert.equal((await request(owner, '/devices/' + randomUUID(), web)).statusCode, 204);
  const device = '/devices/' + randomUUID();
  const payload = { platform: 'android', token: randomUUID() };
  assert.equal((await request(owner, device, payload)).statusCode, 204);
  assert.equal((await request(other, device, payload)).statusCode, 404);
  const examples = JSON.parse(readFileSync('docs v2/valkey-events.schema.json')).examples;
  const invite = examples.find(x => x.type === 'invite.created');
  invite.data.channel = 'email';
  const id = await redis.xadd(stream, '*', 'event', JSON.stringify(invite));
  const accept = consumer(validate, async () => member);
  const first = (await reader.next()).value;

  await assert.rejects(
    accept({
      ...first,
      ack: async () => {
        throw Error('lost ack');
      },
    }),
  );

  await redis.call('XCLAIM', stream, group, 'stalled', '0', id, 'IDLE', '61000');
  assert.equal(await accept((await reader.next()).value), 'duplicate');
  assert.equal((await redis.xpending(stream, group))[0], 0);
  const inbox = (await request(owner)).json().items;
  assert.equal(inbox.length, 1);
  assert.equal((await request(other)).json().items.length, 0);
  const path = '/' + inbox[0].id + '/read';
  assert.equal((await request(other, path)).statusCode, 404);
  assert.equal((await request(owner, path)).statusCode, 204);
  assert.equal((await request(owner)).json().items[0].read, true);
  const box = localMailbox();
  const recipient = 'member@example.invalid';

  const resolve = async () => ({
    recipient,
    subject: 'Invite',
    text: 'Test',
    expiresAt: Date.now() + 60000,
  });

  assert.equal(
    await processOne(resolve, {
      async send(key, letter) {
        await box.send(key, letter);
        throw Error('lost provider response');
      },
    }),
    'pending',
  );

  await pg.query("UPDATE notification_delivery SET available_at=now() WHERE state='pending'");
  assert.equal(await processOne(resolve, box), 'sent');
  assert.equal(box.read(recipient).length, 1);
  assert.equal(await processOne(resolve, box), 'idle');
  const muted = { ...prefs, mutedGroupIds: [invite.data.groupId] };
  assert.deepEqual((await request(owner, '/preferences', muted)).json(), muted);
  invite.id = randomUUID();
  invite.data.inviteId = randomUUID();
  await redis.xadd(stream, '*', 'event', JSON.stringify(invite));
  assert.equal(await accept((await reader.next()).value), 'suppressed');
  assert.equal((await request(owner)).json().items.length, 1);
  const otp = examples.find(x => x.type === 'otp.requested');
  await redis.xadd('identity.events', '*', 'event', JSON.stringify(otp));
  await reader.return();
  const controller = new AbortController();

  await runStreamDelivery(
    NI_TEST_STREAM,
    'runtime',
    {
      recipient: async () => member,
      resolve,
      mail: {
        async send(key, letter) {
          await box.send(key, letter);
          controller.abort();
        },
      },
    },
    AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
  );

  assert.ok(controller.signal.aborted);
  assert.equal(await processOne(resolve, box), 'idle');
  assert.equal(box.read(recipient).length, 2);

  console.log(
    'Passed Identity JWT, four endpoints, isolation, Valkey reclaim and mailbox retry on PostgreSQL',
  );
} finally {
  await reader.return();
  redis.disconnect();
  await app.close();
  unlinkSync(file);
}
