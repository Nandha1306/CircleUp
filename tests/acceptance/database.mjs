// Reuse production query text in an ephemeral PostgreSQL engine. Never open a network pool.
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { consumer, identityEmail, runWorker } from '../../services/notifications/src/consumer.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { getPool, closePool, checkDatabaseReady } from '../../services/notifications/src/db.ts';
import { listNotifications } from '../../services/notifications/src/repositories/notification.repository.ts';
import {
  markRead,
  saveDevice,
  savePrefs,
} from '../../services/notifications/src/repositories/writes.ts';
import { receive, processOne, localMailbox } from '../../services/notifications/src/delivery.ts';
import {
  fanoutArrivalEvent,
  insertArrivalInboxNotification,
} from '../../services/notifications/src/arrival.ts';

const require = createRequire(new URL('../../.tmp/ni-acceptance/package.json', import.meta.url));
const { PGlite } = require('@electric-sql/pglite');
const db = new PGlite();
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = 'postgres://unused.invalid/unused';

// PGlite returns affectedRows where node-postgres returns rowCount.
getPool().query = async (sql, params) => {
  const result = await db.query(sql, params);
  return { ...result, rowCount: result.affectedRows };
};

try {
  console.log((await db.query('SHOW server_version')).rows);

  await db.exec(
    readFileSync('services/notifications/migrations/001_notification_foundation.sql', 'utf8'),
  );

  await assert.rejects(checkDatabaseReady(), /notification_delivery/);
  await db.exec(readFileSync('services/notifications/migrations/002_delivery.sql', 'utf8'));
  await assert.rejects(checkDatabaseReady(), /event_id/);
  await db.exec(readFileSync('services/notifications/migrations/005_arrival_event_id.sql', 'utf8'));
  await checkDatabaseReady();

  const a = crypto.randomUUID(),
    b = crypto.randomUUID(),
    id = crypto.randomUUID();

  await db.query(
    "INSERT INTO notifications(user_id,kind,title) VALUES ($1,'invite.created','A'),($1,'invite.created','B'),($2,'invite.created','C')",
    [a, b],
  );

  const page = await listNotifications(a, 1);
  const cursor = JSON.parse(Buffer.from(page.nextCursor, 'base64url'));
  const second = await listNotifications(a, 1, cursor);
  assert.deepEqual([page.items[0].title, second.items[0].title].sort(), ['A', 'B']);
  assert.equal(second.nextCursor, undefined);
  assert.equal((await markRead(b, cursor.id)).rowCount, 0);
  for (let i = 0; i < 2; i++) assert.equal((await markRead(a, cursor.id)).rowCount, 1);
  assert.equal((await listNotifications(a)).items[0].read, true);
  const prefs = { email: true, push: false, mutedGroupIds: [id] };
  assert.deepEqual((await savePrefs(a, prefs)).rows[0], prefs);
  const mobile = { platform: 'android', token: 'fixture-token-123456' };
  assert.equal((await saveDevice(a, id, mobile)).rowCount, 1);
  assert.equal((await saveDevice(b, id, mobile)).rowCount, 0);

  await saveDevice(a, id, {
    platform: 'web',
    webPush: { endpoint: 'https://example.org', p256dh: 'key', auth: 'fixture' },
  });

  assert.equal((await db.query('SELECT token FROM notification_devices')).rows[0].token, null);
  console.log('pagination, read ownership, preferences and device ownership passed');

  const arrivalGroup = crypto.randomUUID();
  const arrivedUser = crypto.randomUUID();
  const activeRecipient = crypto.randomUUID();
  const mutedRecipient = crypto.randomUUID();
  const revokedRecipient = crypto.randomUUID();
  const suspendedRecipient = crypto.randomUUID();
  const arrivalEvent = {
    id: crypto.randomUUID(),
    type: 'location.arrival',
    version: 1,
    source: 'location',
    occurredAt: new Date().toISOString(),
    subject: crypto.randomUUID(),
    requestId: 'pglite-arrival-fixture',
    data: {
      groupId: arrivalGroup,
      shareId: crypto.randomUUID(),
      alertId: '',
      arrivedUserId: arrivedUser,
    },
  };
  arrivalEvent.data.alertId = arrivalEvent.subject;
  await db.query(
    'INSERT INTO notification_preferences(user_id,muted_group_ids) VALUES($1,$2)',
    [mutedRecipient, [arrivalGroup]],
  );

  const arrivalAdapters = () => {
    const checks = new Map();

    return {
      listEligibleGroupMembers: async groupId => {
        assert.equal(groupId, arrivalGroup);
        return [
          arrivedUser,
          activeRecipient,
          mutedRecipient,
          revokedRecipient,
          suspendedRecipient,
          activeRecipient,
        ];
      },
      isCurrent: async (_event, recipientId) => {
        const count = (checks.get(recipientId) ?? 0) + 1;
        checks.set(recipientId, count);

        if (recipientId === arrivedUser) return true;
        if (recipientId === revokedRecipient) return count === 1;
        // This fixture stands in for a live account-status check. Production still
        // needs an Identity adapter; Groups membership alone cannot establish this.
        if (recipientId === suspendedRecipient) return false;
        return recipientId === activeRecipient || recipientId === mutedRecipient;
      },
      isMuted: async (groupId, recipientId) => {
        const result = await db.query(
          'SELECT $1::uuid=ANY(muted_group_ids) AS muted FROM notification_preferences WHERE user_id=$2',
          [groupId, recipientId],
        );
        return result.rows[0]?.muted === true;
      },
      insertInbox: async (recipientId, event) =>
        insertArrivalInboxNotification(recipientId, event),
      checks,
    };
  };

  const firstArrivalAdapters = arrivalAdapters();
  assert.equal(await fanoutArrivalEvent(arrivalEvent, firstArrivalAdapters), 1);
  assert.equal(firstArrivalAdapters.checks.get(revokedRecipient), 2);
  assert.equal(firstArrivalAdapters.checks.get(suspendedRecipient), 1);

  const arrivalRows = () =>
    db.query(
      'SELECT event_id,user_id,kind,group_id FROM notifications WHERE event_id=$1',
      [arrivalEvent.id],
    );
  assert.deepEqual((await arrivalRows()).rows, [
    {
      event_id: arrivalEvent.id,
      user_id: activeRecipient,
      kind: 'location_arrival',
      group_id: arrivalGroup,
    },
  ]);
  assert.equal(
    (
      await db.query('SELECT 1 FROM notification_delivery WHERE event_id=$1', [
        arrivalEvent.id,
      ])
    ).rowCount,
    0,
  );

  // The SQL mute guard remains effective even if a stale fanout adapter says "not muted".
  assert.equal(await insertArrivalInboxNotification(mutedRecipient, arrivalEvent), false);
  assert.equal((await arrivalRows()).rowCount, 1);

  const replayAdapters = arrivalAdapters();
  assert.equal(await fanoutArrivalEvent(arrivalEvent, replayAdapters), 0);
  assert.equal((await arrivalRows()).rowCount, 1);
  console.log(
    'arrival fanout, inbox-only idempotency, mute and live-eligibility suppression passed (synthetic account-status adapter; production Identity integration pending)',
  );

  const event = {
    id,
    version: 1,
    type: 'invite.created',
    source: 'groups',
    data: { inviteId: b, channel: 'email' },
  };

  assert.equal(await receive(event), 'queued');
  assert.equal(await receive(event), 'duplicate');
  assert.equal(await receive({ ...event, id: crypto.randomUUID() }), 'duplicate');
  const box = localMailbox();

  const resolve = async () => ({
    recipient: 'test@example.org',
    subject: 'Test',
    text: 'fixture',
    expiresAt: Date.now() + 60000,
  });

  assert.equal(
    await processOne(resolve, {
      send: async () => {
        throw Error('offline');
      },
    }),
    'pending',
  );

  assert.equal(await processOne(resolve, box), 'idle');
  await db.exec('UPDATE notification_delivery SET available_at=now()');
  assert.equal(await processOne(resolve, box), 'sent');
  assert.equal(await processOne(resolve, box), 'idle');
  assert.equal(box.read('test@example.org').length, 1);

  assert.equal(
    await receive({
      id: a,
      type: 'otp.requested',
      source: 'identity',
      version: 1,
      data: { deliveryId: id },
    }),
    'queued',
  );

  assert.equal(
    await processOne(async () => ({ ...(await resolve()), expiresAt: 0 }), box),
    'failed',
  );

  assert.equal(box.read('test@example.org').length, 1);
  console.log('receipt replay, retry delay, mailbox delivery and expiry passed');
  const schema = JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8'));
  const ajv = new Ajv({ strict: false });
  addFormats(ajv);
  const accept = consumer(ajv.compile(schema), async () => a);
  const value = structuredClone(schema.examples.find(x => x.type === 'invite.created'));
  value.data.channel = 'email';
  let acknowledgements = 0;

  const entry = {
    stream: 'groups.events',
    value,
    ack: async () => {
      acknowledgements++;
    },
  };

  await assert.rejects(accept({ ...entry, stream: 'identity.events' }));
  await assert.rejects(accept({ ...entry, value: { ...value, data: {} } }));
  assert.equal(acknowledgements, 0);

  await assert.rejects(
    accept({
      ...entry,
      ack: async () => {
        throw Error('lost ack');
      },
    }),
    /lost ack/,
  );

  assert.equal(await accept(entry), 'duplicate');
  assert.equal(acknowledgements, 1);

  assert.equal(
    (await listNotifications(a)).items.filter(x => x.groupId === value.data.groupId).length,
    1,
  );

  assert.equal((await listNotifications(b)).items.length, 1);
  const controller = new AbortController();
  box.clear();

  await runWorker(
    resolve,
    {
      send: async (key, letter) => {
        await box.send(key, letter);
        controller.abort();
      },
    },
    AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
  );

  assert.equal(box.read('test@example.org').length, 1);
  const deliveryId = crypto.randomUUID();
  const direct = identityEmail(box, deliveryId);
  const input = { recipient: 'otp@example.org', code: '012345', expiresAt: Date.now() + 60000 };
  await assert.rejects(direct.send({ ...input, expiresAt: 0 }));
  await direct.send(input);
  await identityEmail(box, deliveryId).send(input);
  assert.equal(box.read(input.recipient).length, 1);
  assert.ok(box.read(input.recipient)[0].text.includes(input.code));

  // Default email-off still allows an inbox item. Muting disables both.
  const invite = () => ({
    ...value,
    id: crypto.randomUUID(),
    data: { ...value.data, inviteId: crypto.randomUUID() },
  });

  assert.equal(await receive(invite(), b), 'suppressed');
  assert.equal((await listNotifications(b)).items.length, 2);
  await savePrefs(b, { email: true, push: true, mutedGroupIds: [value.data.groupId] });
  assert.equal(await receive(invite(), b), 'suppressed');
  assert.equal((await listNotifications(b)).items.length, 2);
  await savePrefs(b, { ...prefs, mutedGroupIds: [] });
  assert.equal(await receive(invite(), b), 'queued');
  await savePrefs(b, { ...prefs, email: false });
  assert.equal(await processOne(resolve, box), 'suppressed');
  assert.equal(box.read('test@example.org').length, 1);
  box.clear();

  // Simulate a crash after the provider accepts but before the receipt is marked sent.
  const otp = {
    id: crypto.randomUUID(),
    type: 'otp.requested',
    source: 'identity',
    version: 1,
    data: { deliveryId: crypto.randomUUID() },
  };

  await receive(otp);
  assert.equal(await processOne(resolve, box), 'sent');

  await db.query(
    "UPDATE notification_delivery SET state='pending',available_at=now() WHERE event_id=$1",
    [otp.id],
  );

  assert.equal(await processOne(resolve, box), 'sent');
  assert.equal(box.read('test@example.org').length, 1);
  box.clear();
  console.log('readiness, preferences, mute rules and replay after send passed');

  console.log(
    'schema, stream origin, lost acknowledgement, inbox isolation and OTP adapter passed',
  );
} finally {
  await closePool();
  await db.close();
}
