import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { eraseMember as eraseCalls } from '../services/calls/src/erasure.js';
import { eraseMember as eraseEvents } from '../services/events/src/erasure.js';
import { eraseMember as eraseExpenses } from '../services/expenses/src/erasure.js';
import { eraseMember as eraseGroups } from '../services/groups/src/erasure.js';
import { AccountDeletions, ERASURE_SERVICES } from '../services/identity/src/deletions.js';
import { PostgresRegistrationRepository } from '../services/identity/src/registration/repository.js';
import { RegistrationService } from '../services/identity/src/registration/service.js';
import { eraseMember as eraseLocation } from '../services/location/src/erasure.js';
import { eraseMember as eraseMedia } from '../services/media/src/erasure.js';
import { eraseMember as eraseNotifications } from '../services/notifications/src/erasure.js';

const testUrl = process.env.ERASURE_TEST_URL;

const ana = 'aaaaaaaa-0000-4000-8000-000000000001';
const ben = 'bbbbbbbb-0000-4000-8000-000000000002';
const cam = 'cccccccc-0000-4000-8000-000000000003';
const circle = '11111111-1111-4111-8111-111111111111';
const day = 24 * 60 * 60_000;

/** Create a throwaway database, apply one service's migrations, run the checks, then drop it. */
async function withServiceDb(service: string, run: (db: pg.Pool) => Promise<void>): Promise<void> {
  const name = `erase_${service}_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: testUrl });
  const target = new URL(testUrl!);
  target.pathname = `/${name}`;
  const db = new pg.Pool({ connectionString: target.href });
  const closed = new Set<Promise<void>>();

  db.on('connect', client => {
    closed.add(new Promise<void>(resolve => client.once('end', () => resolve())));
  });

  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    const directory = `services/${service}/migrations`;

    for (const file of readdirSync(directory).filter(file => file.endsWith('.sql')).sort()) {
      await db.query(readFileSync(join(directory, file), 'utf8'));
    }

    await run(db);
  } finally {
    await db.end();
    await Promise.all(closed);
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.end();
  }
}

/** Read every row of every table as text, prefixed with its table name. */
async function snapshot(db: pg.Pool): Promise<string[]> {
  const { rows: tables } = await db.query<{ name: string }>(
    `SELECT format('%I.%I',schemaname,tablename) AS name FROM pg_tables
     WHERE schemaname NOT IN ('pg_catalog','information_schema')`,
  );
  const all: string[] = [];

  for (const { name } of tables) {
    const { rows } = await db.query<{ row: string }>(`SELECT to_jsonb(t)::text AS row FROM ${name} t`);
    all.push(...rows.map(({ row }) => `${name} ${row}`));
  }

  return all.sort();
}

/**
 * Erase Ana and prove the reach of it: every changed or removed row was about Ana, no erased table
 * mentions her any more, and a second run changes nothing.
 */
async function erases(
  db: pg.Pool,
  erase: () => Promise<void>,
  options: { emptied: string[]; shared?: string[] },
): Promise<void> {
  const before = await snapshot(db);
  await erase();
  const after = await snapshot(db);
  const shared = options.shared ?? [];

  const touched = before.filter(row => !after.includes(row));
  expect(touched.filter(row => !row.includes(ana) && !shared.some(table => row.startsWith(table + ' '))))
    .toEqual([]);

  for (const table of options.emptied) {
    expect(before.some(row => row.startsWith(table + ' ') && row.includes(ana)), table).toBe(true);
    expect(after.filter(row => row.startsWith(table + ' ') && row.includes(ana)), table).toEqual([]);
  }

  await erase();
  expect(await snapshot(db)).toEqual(after);
}

describe.skipIf(!testUrl)('account deletion in Identity', () => {
  /** Add Ana, Ben and the teen Cam, who is linked to Ana. */
  async function people(db: pg.Pool) {
    await db.query(
      `INSERT INTO identity.accounts(id,email,email_verified_at,display_name,date_of_birth,region,consent_version,registration_policy_version)
       VALUES ($1,'ana@example.test',now(),'Ana','1990-05-10','IN','v1',1),
              ($2,'ben@example.test',now(),'Ben','1995-02-20','IN','v1',1),
              ($3,'cam@example.test',now(),'Cam','2011-08-15','IN','v1',1)`,
      [ana, ben, cam],
    );

    for (const account of [ana, ana, ben]) {
      await db.query(
        `INSERT INTO identity.sessions(id,account_id,expires_at) VALUES ($1,$2,now()+interval '30 days')`,
        [randomUUID(), account],
      );
    }

    const link = randomUUID();
    await db.query(
      `INSERT INTO identity.guardian_links(id,child_id,guardian_email,guardian_id,status,created_at,expires_at)
       VALUES ($1,$2,'ana@example.test',$3,'ACTIVE',now(),now()+interval '7 days'),
              ($4,$2,'ben@example.test',NULL,'PENDING',now(),now()+interval '7 days')`,
      [link, cam, ana, randomUUID()],
    );
    await db.query(
      `INSERT INTO identity.guardian_consents(id,link_id,guardian_id,action,consent_version,request_id,created_at)
       VALUES ($1,$2,$3,'GRANTED','v1','request',now())`,
      [randomUUID(), link, ana],
    );
    await db.query('INSERT INTO identity.teachers(account_id,granted_by) VALUES ($1,$2)', [ana, ben]);

    // An admin once suspended and reinstated Ana.
    await db.query(
      `INSERT INTO identity.user_moderation_audit(actor_id,target_id,action,reason,request_id)
       VALUES ($1,$2,'suspend','Test','request')`,
      [ben, ana],
    );
    await db.query(
      `INSERT INTO identity.user_moderation_idempotency(actor_id,idempotency_key,target_id,request_hash,response)
       VALUES ($1,'moderation-key-0001',$2,$3,'{"displayName":"Ana"}')`,
      [ben, ana, 'a'.repeat(64)],
    );
  }

  /** Count live sessions of one account. */
  const live = async (db: pg.Pool, account: string) =>
    (await db.query('SELECT id FROM identity.sessions WHERE account_id=$1 AND revoked_at IS NULL', [account]))
      .rowCount;

  it('waits seven days, can be cancelled, and refuses sign-in once erasing starts', async () => {
    await withServiceDb('identity', async db => {
      await people(db);
      let now = Date.now();
      const deletions = new AccountDeletions(db, () => now);
      const registration = new PostgresRegistrationRepository(db);
      /** Run the check every new login makes inside its transaction. */
      const signIn = () =>
        registration.transaction('ana@example.test', queries =>
          queries.lockGuardianFacts(ana, new Date(now)),
        );

      const first = await deletions.schedule(ana);
      expect(first).toEqual({ scheduled: true, eraseAt: new Date(now + 7 * day).toISOString() });
      expect(await live(db, ana)).toBe(0);
      expect(await live(db, ben)).toBe(1);
      expect((await db.query('SELECT id FROM identity.event_outbox')).rowCount).toBe(2);
      expect(await deletions.schedule(ana)).toEqual(first);

      now += 6 * day;
      await expect(signIn()).resolves.toBeDefined();
      expect(await deletions.due('groups')).toEqual([]);
      await deletions.cancel(ana);
      expect(await deletions.status(ana)).toEqual({ scheduled: false });
      await deletions.cancel(ana);

      await deletions.schedule(ana);
      now += 7 * day;
      await expect(deletions.cancel(ana)).rejects.toMatchObject({ code: 'DELETION_STARTED' });
      await expect(signIn()).rejects.toMatchObject({ code: 'ACCOUNT_BEING_ERASED' });
      await expect(deletions.due('payments')).rejects.toMatchObject({ code: 'INVALID_SERVICE' });
    });
  }, 30_000);

  it('erases the account only after all seven services, starting with Groups', async () => {
    await withServiceDb('identity', async db => {
      await people(db);
      let now = Date.now();
      const deletions = new AccountDeletions(db, () => now);
      await deletions.schedule(ana);
      now += 7 * day;

      const others = ERASURE_SERVICES.filter(service => service !== 'groups');
      for (const service of others) expect(await deletions.due(service)).toEqual([]);

      expect(await deletions.due('groups')).toEqual([{ userId: ana, email: 'ana@example.test' }]);
      await deletions.confirm('groups', ana);
      expect(await deletions.due('groups')).toEqual([]);
      for (const service of others) expect(await deletions.due(service)).toEqual([{ userId: ana, email: '' }]);

      for (const service of others.slice(0, 4)) await deletions.confirm(service, ana);
      await deletions.confirm(others[0], ana);
      await deletions.confirm(others[0], ben);
      expect((await db.query('SELECT id FROM identity.accounts WHERE id=$1', [ana])).rowCount).toBe(1);

      const before = await snapshot(db);
      // The last two services report at the same moment.
      await Promise.all(others.slice(4).map(service => deletions.confirm(service, ana)));
      const after = await snapshot(db);

      expect(before.filter(row => !after.includes(row) && !row.includes(ana)).filter(row =>
        !row.startsWith('identity.guardian_consents ') && !row.startsWith('identity.refresh_credentials '),
      )).toEqual([]);
      expect(after.filter(row => row.includes('ana@example.test') || row.includes('"Ana"'))).toEqual([]);

      // Only the deletion record and the admin audit row still hold the opaque id.
      const left = after.filter(row => row.includes(ana)).map(row => row.split(' ')[0]);
      expect([...new Set(left)].sort()).toEqual([
        'identity.account_deletions', 'identity.event_outbox', 'identity.user_moderation_audit',
      ]);
      expect((await db.query('SELECT status FROM identity.account_deletions')).rows).toEqual([{ status: 'DONE' }]);
      expect((await db.query('SELECT id FROM identity.accounts ORDER BY id')).rows).toEqual([{ id: ben }, { id: cam }]);
    });
  }, 30_000);

  it('counts a wrong code, accepts the right one once, and lets the email register again', async () => {
    await withServiceDb('identity', async db => {
      await people(db);
      let now = Date.now();
      const registration = new RegistrationService(
        new PostgresRegistrationRepository(db), randomBytes(32), { now: () => now },
      );
      const issued = await registration.issue('ana@example.test');
      if (!issued.issued) throw new Error('No code');
      const wrong = issued.code === '000000' ? '111111' : '000000';

      await expect(registration.confirmCode('ana@example.test', wrong)).rejects.toMatchObject({ code: 'INVALID_OTP' });
      expect((await db.query('SELECT failed_attempts FROM identity.email_challenges')).rows).toEqual([{ failed_attempts: 1 }]);
      await registration.confirmCode('ana@example.test', issued.code);
      await expect(registration.confirmCode('ana@example.test', issued.code)).rejects.toMatchObject({ code: 'INVALID_OTP' });

      const deletions = new AccountDeletions(db, () => now);
      await deletions.schedule(ana);
      now += 7 * day;
      await deletions.due('groups');
      for (const service of ERASURE_SERVICES) await deletions.confirm(service, ana);

      const again = await registration.issue('ana@example.test');
      if (!again.issued) throw new Error('No second code');
      await registration.verify(
        'ana@example.test', again.code,
        { displayName: 'New Ana', dateOfBirth: '1990-05-10', region: 'IN', consentVersion: 'v1' },
        async () => ({ accessToken: 'token', tokenType: 'Bearer', expiresIn: 60 }),
      );
      const { rows } = await db.query("SELECT id FROM identity.accounts WHERE email='ana@example.test'");
      expect(rows).toHaveLength(1);
      expect(rows[0].id).not.toBe(ana);
    });
  }, 30_000);
});

describe.skipIf(!testUrl)('account deletion in the other services', () => {
  it('groups: hands over owned circles, disables empty ones and removes invitations', async () => {
    await withServiceDb('groups', async db => {
      const alone = randomUUID();
      const bens = randomUUID();
      await db.query(
        `INSERT INTO groups(id,name,region) VALUES ($1,'Shared','IN'),($2,'Alone','IN'),($3,'Ben only','IN')`,
        [circle, alone, bens],
      );
      await db.query(
        `INSERT INTO memberships(group_id,user_id,role,status,joined_at) VALUES
         ($1,$4,'owner','active',now()-interval '9 days'),($1,$6,'member','active',now()-interval '2 days'),
         ($1,$5,'member','active',now()-interval '5 days'),($2,$4,'owner','active',now()),
         ($3,$5,'owner','active',now()),($3,$4,'member','left',now())`,
        [circle, alone, bens, ana, ben, cam],
      );
      await db.query('INSERT INTO group_join_approvals(group_id,user_id) VALUES ($1,$2),($1,$3)', [bens, ana, cam]);
      await db.query(
        `INSERT INTO group_invites(group_id,channel,recipient,token_hash) VALUES
         ($1,'email','ana@example.test',$2),($1,'email','ben@example.test',$3)`,
        [bens, 'a'.repeat(64), 'b'.repeat(64)],
      );
      await db.query('INSERT INTO member_blocks (blocker_id,blocked_id) VALUES ($1,$2),($2,$1),($2,$3)', [ana, ben, cam]);
      await db.query('INSERT INTO class_location_consents(group_id,child_id,parent_id) VALUES ($1,$2,$3),($1,$3,$2)', [circle, ana, ben]);

      await erases(db, () => eraseGroups(db, ana, 'Ana@Example.test'), {
        emptied: ['public.memberships', 'public.group_join_approvals', 'public.member_blocks',
          'public.class_location_consents'],
        // The hand-over changes the circle and its new owner; only Ana's invitation goes.
        shared: ['public.groups', 'public.memberships', 'public.group_invites'],
      });

      expect((await db.query('SELECT user_id,role FROM memberships WHERE group_id=$1 ORDER BY user_id', [circle])).rows)
        .toEqual([{ user_id: ben, role: 'owner' }, { user_id: cam, role: 'member' }]);
      expect((await db.query('SELECT name,is_disabled FROM groups ORDER BY name')).rows).toEqual([
        { name: 'Alone', is_disabled: true }, { name: 'Ben only', is_disabled: false }, { name: 'Shared', is_disabled: false },
      ]);
      expect((await db.query('SELECT recipient FROM group_invites')).rows).toEqual([{ recipient: 'ben@example.test' }]);
      expect((await db.query('SELECT user_id FROM memberships WHERE group_id=$1', [bens])).rows).toEqual([{ user_id: ben }]);
    });
  }, 30_000);

  it('location: removes shares, points, pins, alerts and retry records', async () => {
    await withServiceDb('location', async db => {
      for (const person of [ana, ben]) {
        const share = randomUUID();
        await db.query(
          `INSERT INTO location_shares(id,gid,uid,region,ends) VALUES ($1,$2,$3,'IN',now()+interval '10 minutes')`,
          [share, circle, person],
        );
        await db.query(
          `INSERT INTO location_points(share,point,expires) VALUES ($1,$2,now()+interval '1 minute')`,
          [share, { latitude: 1, longitude: 2, of: person }],
        );
        await db.query(
          `INSERT INTO location_arrival_alerts(share_id,group_id,owner_id,pin_id,destination,destination_label)
           VALUES ($1,$2,$3,$4,'{}','Gate')`,
          [share, circle, person, randomUUID()],
        );
        await db.query(
          `INSERT INTO location_pins(gid,uid,region,position,expires) VALUES ($1,$2,'IN','{}',now()+interval '1 hour')`,
          [circle, person],
        );
        await db.query(
          `INSERT INTO location_requests(actor,operation,key,fingerprint,result) VALUES ($1,'pin','key','print','{}')`,
          [person],
        );
      }

      await erases(db, () => eraseLocation(db, ana), {
        emptied: ['public.location_shares', 'public.location_points', 'public.location_arrival_alerts',
          'public.location_pins', 'public.location_requests'],
      });
      expect((await db.query('SELECT uid FROM location_shares')).rows).toEqual([{ uid: ben }]);
    });
  }, 30_000);

  it('media: deletes her photos and frees only her space', async () => {
    await withServiceDb('media', async db => {
      await db.query('INSERT INTO media.albums(group_id,used_bytes,reserved_bytes) VALUES ($1,1500,70)', [circle]);

      for (const [person, bytes, status] of [[ana, 1000, 'ready'], [ana, 70, 'reserved'], [ben, 500, 'ready']] as const) {
        const id = randomUUID();
        await db.query(
          `INSERT INTO media.photo_reservations(id,group_id,uploader_id,bytes,content_type,caption,object_key,upload_token,status,expires_at,idempotency_key,request_hash)
           VALUES ($1,$2,$3,$4,'image/jpeg','Words',$5,'token',$6,now()+interval '1 hour',$7,'hash')`,
          [id, circle, person, bytes, 'private/' + id, status, 'photo-key-' + id],
        );
      }

      await erases(db, () => eraseMedia(db, ana), { emptied: [], shared: ['media.albums'] });

      expect((await db.query('SELECT status,caption,storage_cleanup_pending FROM media.photo_reservations WHERE uploader_id=$1', [ana])).rows)
        .toEqual(Array(2).fill({ status: 'deleted', caption: null, storage_cleanup_pending: true }));
      expect((await db.query('SELECT used_bytes,reserved_bytes FROM media.albums')).rows)
        .toEqual([{ used_bytes: '500', reserved_bytes: '0' }]);
    });
  }, 30_000);

  it('notifications: removes inbox, preferences, devices and delivery jobs', async () => {
    await withServiceDb('notifications', async db => {
      for (const person of [ana, ben]) {
        await db.query(`INSERT INTO notifications(user_id,kind,title) VALUES ($1,'invite.created','Hello')`, [person]);
        await db.query('INSERT INTO notification_preferences(user_id) VALUES ($1)', [person]);
        await db.query(
          `INSERT INTO notification_devices(device_id,user_id,platform,token) VALUES ($1,$2,'android',$3)`,
          [randomUUID(), person, ('synthetic-device-' + person).padEnd(64, 'x')],
        );
        await db.query(
          `INSERT INTO notification_delivery(event_id,kind,reference_id,member_id,group_id) VALUES ($1,'invite.created',$2,$3,$4)`,
          [randomUUID(), randomUUID(), person, circle],
        );
      }

      await db.query(
        `INSERT INTO notification_parent_locks(child_id,guardian_id)
         VALUES ($1,$2),($2,$1),($2,$3)`,
        [ana, ben, cam],
      );
      await erases(db, () => eraseNotifications(db, ana), {
        emptied: ['public.notifications', 'public.notification_preferences', 'public.notification_devices',
          'public.notification_delivery', 'public.notification_parent_locks'],
      });
      expect((await db.query('SELECT child_id,guardian_id FROM notification_parent_locks')).rows)
        .toEqual([{ child_id: ben, guardian_id: cam }]);
    });
  }, 30_000);

  it('expenses: changes nothing, so other people keep correct balances', async () => {
    await withServiceDb('expenses', async db => {
      await db.query(`INSERT INTO expense_ledgers(group_id,currency) VALUES ($1,'INR')`, [circle]);
      await db.query(
        `INSERT INTO expense_settlements(id,group_id,currency,from_user_id,to_user_id,amount_minor,idempotency_key,fingerprint)
         VALUES ($1,$2,'INR',$3,$4,400,'settlement-key-0001','print')`,
        [randomUUID(), circle, ana, ben],
      );
      const before = await snapshot(db);
      await eraseExpenses();
      expect(await snapshot(db)).toEqual(before);
    });
  }, 30_000);

  it('calls: ends her one-to-one call, leaves a group call running and keeps call history', async () => {
    await withServiceDb('calls', async db => {
      const [direct, group, ended] = [randomUUID(), randomUUID(), randomUUID()];
      await db.query(
        `INSERT INTO calls(id,group_id,region,mode,status,started_by,callee_id,max_participants,expires_at) VALUES
         ($1,$4,'IN','audio','active',$7,$6,2,now()+interval '1 hour'),
         ($2,$5,'IN','audio','active',$7,NULL,8,now()+interval '1 hour'),
         ($3,$5,'IN','audio','ended',$6,NULL,8,now()+interval '1 hour')`,
        [direct, group, ended, circle, randomUUID(), ana, ben],
      );
      for (const call of [direct, group, ended]) {
        await db.query('INSERT INTO call_participants(call_id,user_id) VALUES ($1,$2),($1,$3)', [call, ana, ben]);
        await db.query(
          `INSERT INTO call_receipts(actor,operation,key,hash,call_id) VALUES ($1,'join',$3::text,'hash',$3::uuid),($2,'join',$3::text,'hash',$3::uuid)`,
          [ana, ben, call],
        );
      }
      await db.query('INSERT INTO call_declines(call_id,user_id) VALUES ($1,$2),($1,$3)', [ended, ana, ben]);

      await erases(db, () => eraseCalls(db, ana), {
        emptied: ['public.call_participants', 'public.call_declines', 'public.call_receipts'],
        // Ben is marked as having left the one-to-one call that ended.
        shared: ['public.call_participants'],
      });
      const { rows } = await db.query('SELECT id,status FROM calls');
      expect(Object.fromEntries(rows.map(row => [row.id, row.status]))).toEqual({
        [direct]: 'ended', [group]: 'active', [ended]: 'ended',
      });
      expect((await db.query('SELECT 1 FROM call_participants WHERE user_id=$1 AND left_at IS NULL AND call_id=$2', [ben, group])).rowCount).toBe(1);
    });
  }, 30_000);

  it('events: removes replies and votes but keeps what she created', async () => {
    await withServiceDb('events', async db => {
      const [event, poll, option] = [randomUUID(), randomUUID(), randomUUID()];
      await db.query(
        `INSERT INTO events(id,group_id,organizer_id,title,starts_at,time_zone,place,cancelled_at,cancelled_by)
         VALUES ($1,$2,$3,'Picnic',now()+interval '1 day','Asia/Kolkata','Park',now(),$3)`,
        [event, circle, ana],
      );
      await db.query(
        `INSERT INTO group_polls(id,group_id,creator_id,question,closes_at) VALUES ($1,$2,$3,'Snack?',now()+interval '1 day')`,
        [poll, circle, ana],
      );
      await db.query(`INSERT INTO group_poll_options(poll_id,id,position,label) VALUES ($1,$2,0,'Cake')`, [poll, option]);

      for (const person of [ana, ben]) {
        await db.query(`INSERT INTO event_rsvps(event_id,user_id,choice) VALUES ($1,$2,'yes')`, [event, person]);
        await db.query('INSERT INTO group_poll_votes(poll_id,user_id,option_id) VALUES ($1,$2,$3)', [poll, person, option]);
        await db.query(
          `INSERT INTO group_poll_receipts(user_id,idempotency_key,request_hash,response) VALUES ($1,'poll-key-000000001','hash','{}')`,
          [person],
        );
        await db.query(
          `INSERT INTO event_change_idempotency(caller_id,idempotency_key,request_hash,event_id)
           VALUES ($1,'change-key-00000001','hash',$2)`,
          [person, event],
        );
      }

      await erases(db, () => eraseEvents(db, ana), {
        emptied: [
          'public.event_rsvps',
          'public.group_poll_votes',
          'public.group_poll_receipts',
          'public.event_change_idempotency',
        ],
      });
      // The event is still cancelled, but no longer says that Ana cancelled it.
      expect((await db.query('SELECT cancelled_at IS NOT NULL AS cancelled,cancelled_by FROM events')).rows)
        .toEqual([{ cancelled: true, cancelled_by: null }]);
      expect((await db.query('SELECT id FROM group_polls')).rowCount).toBe(1);
    });
  }, 30_000);
});
