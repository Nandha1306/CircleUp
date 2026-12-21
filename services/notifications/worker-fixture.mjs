// Offline command. Never attach a fixture consumer to a developer's live queue.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { runDeliveryRuntime } from './src/consumer.ts';
import { localMailbox } from './src/delivery.ts';
import { closePool, getPool } from './src/db.ts';

if (process.env.NODE_ENV === 'production') throw Error('Development fixtures only');
process.env.CIRCLEUP_LOCAL = '1';
process.env.DATABASE_URL = 'postgres://unused.invalid/fixture';
const require = createRequire(new URL('../../.tmp/ni-acceptance/package.json',import.meta.url));
const { PGlite } = require('@electric-sql/pglite');
const db = new PGlite();
const read = path => readFileSync(new URL(path,import.meta.url),'utf8');
const schema = JSON.parse(read('../../docs v2/valkey-events.schema.json'));
const ajv = new Ajv({strict:false});
addFormats(ajv);
const box = localMailbox();
try {
  for (const name of ['001_notification_foundation','002_delivery'])
    await db.exec(read('./migrations/'+name+'.sql'));
  getPool().query = async (sql,params) => {
    const result = await db.query(sql,params);
    return {...result,rowCount:result.affectedRows};
  };
  const stop = new AbortController();
  let acks = 0;
  function finishIfDrained() {
    if (box.read(address).length === 2 && acks === 4) stop.abort();
  }
  const address = 'fixture@example.invalid';
  const entries = schema.examples.filter(x => ['otp.requested','invite.created'].includes(x.type));
  await runDeliveryRuntime({
    validate:ajv.compile(schema),
    async *entries() {
      for (const value of entries) {
        if (value.type === 'invite.created') value.data.channel = 'email';
        const entry = {stream:value.source+'.events',value,ack:async () => {acks++; finishIfDrained();}};
        yield entry;
        yield entry;
      }
    },
    recipient:async () => undefined, // explicit external invitation fixture
    resolve:async job => ({recipient:address,subject:job.kind,text:'Fixture only',expiresAt:Date.now()+60000}),
    mail:{async send(key,letter) {
      await box.send(key,letter);
      finishIfDrained();
    }},
  },AbortSignal.any([stop.signal,AbortSignal.timeout(8000)]));
  assert.equal(acks,4);
  assert.equal(box.read(address).length,2);
  assert.equal((await db.query("SELECT * FROM notification_delivery WHERE state='sent'")).rows.length,2);
  console.log('Offline fixture passed: 4 acknowledgements, 2 receipts, 2 mailbox messages, no external sends.');
} finally {
  box.clear();
  await closePool();
  await db.close();
}
