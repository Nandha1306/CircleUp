import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { memberExport as exportIdentity } from '../services/identity/src/export.js';
import { memberExport as exportGroups } from '../services/groups/src/export.js';
import { memberExport as exportLocation } from '../services/location/src/export.js';
import { memberExport as exportMedia } from '../services/media/src/export.js';
import { memberExport as exportNotifications } from '../services/notifications/src/export.js';
import { memberExport as exportExpenses } from '../services/expenses/src/export.js';
import { memberExport as exportCalls } from '../services/calls/src/export.js';
import { memberExport as exportEvents } from '../services/events/src/export.js';

const testUrl = process.env.EXPORT_TEST_URL;

/** Create a throwaway database, apply one service's migrations in order, run checks, then drop it. */
async function withServiceDb(
  service: string,
  run: (db: pg.Pool) => Promise<void>,
): Promise<void> {
  const dbName = `export_${service}_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: testUrl });
  const targetUrl = new URL(testUrl!);
  targetUrl.pathname = `/${dbName}`;
  let db: pg.Pool | undefined;
  const clientEnds = new Set<Promise<void>>();

  try {
    await admin.query(`CREATE DATABASE "${dbName}"`);
    db = new pg.Pool({ connectionString: targetUrl.href });
    db.on('connect', client => {
      const ended = new Promise<void>(resolve => client.once('end', () => resolve()));
      clientEnds.add(ended);
      void ended.then(() => clientEnds.delete(ended));
    });

    const dir = `services/${service}/migrations`;
    const files = readdirSync(dir)
      .filter(file => /^\d+.*\.sql$/.test(file))
      .sort();

    for (const file of files) {
      await db.query(readFileSync(join(dir, file), 'utf8'));
    }

    await run(db);
  } finally {
    await db?.end();
    // Pool shutdown can finish before its sockets close; never force-drop live clients.
    await Promise.all(clientEnds);

    try {
      await admin.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    } finally {
      await admin.end();
    }
  }
}

/** Assert none of the forbidden private values appear anywhere in the serialized export. */
function expectNoSecrets(value: unknown, forbidden: string[]) {
  const serialized = JSON.stringify(value);

  for (const secret of forbidden) {
    expect(serialized).not.toContain(secret);
  }
}

describe.skipIf(!testUrl)('member export across all eight service databases', () => {
  const userA = 'aaaaaaaa-0000-4000-8000-000000000001';
  const userB = 'bbbbbbbb-0000-4000-8000-000000000002';
  const emptyUser = 'eeeeeeee-0000-4000-8000-000000000005';
  const emailA = 'ana@example.test';
  const emailB = 'ben@example.test';
  const groupA = '11111111-1111-4111-8111-111111111111';
  const groupB = '22222222-2222-4222-8222-222222222222';
  const secretToken = 'secret-token-never-export-123456';
  const objectKey = 'private/groups/1111/photos/secret-key';
  const idempotencyKey = 'idempotency-key-never-export-12345';
  const fingerprint = 'deadbeef'.repeat(8);

  it('exports only member A data from identity and refuses an unknown account', async () => {
    await withServiceDb('identity', async db => {
      const sessionIdA = randomUUID();
      const sessionIdB = randomUUID();
      const userC = 'cccccccc-0000-4000-8000-000000000003';
      const emailC = 'cam@example.test';

      await db.query(
        `INSERT INTO identity.accounts(id,email,email_verified_at,display_name,date_of_birth,region,consent_version,registration_policy_version)
         VALUES ($1,$2,now(),'Ana','2000-05-10','IN','v1',1),
                ($3,$4,now(),'Ben','1995-02-20','US','v1',1),
                ($5,$6,now(),'Cam','2010-08-15','IN','v1',1)`,
        [userA, emailA, userB, emailB, userC, emailC],
      );

      await db.query('INSERT INTO identity.teachers(account_id,granted_by) VALUES($1,$2)', [
        userA,
        userB,
      ]);

      await db.query(
        `INSERT INTO identity.sessions(id,account_id,expires_at) VALUES ($1,$2,now()+interval '1 day'),($3,$4,now()+interval '1 day')`,
        [sessionIdA, userA, sessionIdB, userB],
      );

      await db.query(
        `INSERT INTO identity.refresh_credentials(digest,session_id,expires_at) VALUES ($1,$2,now()+interval '1 day')`,
        [fingerprint, sessionIdA],
      );

      // Answered link where A is the parent and B is the teen.
      await db.query(
        `INSERT INTO identity.guardian_links(id,child_id,guardian_email,guardian_id,status,created_at,expires_at)
         VALUES ($1,$2,$3,$4,'ACTIVE',now(),now()+interval '7 days')`,
        [randomUUID(), userB, emailA, userA],
      );

      // Unanswered incoming link from a different teen to A's email must be left out.
      await db.query(
        `INSERT INTO identity.guardian_links(id,child_id,guardian_email,guardian_id,status,created_at,expires_at)
         VALUES ($1,$2,$3,NULL,'PENDING',now(),now()+interval '7 days')`,
        [randomUUID(), userC, emailA],
      );

      const exported = await exportIdentity(db, userA);

      expect(exported.profile.id).toBe(userA);
      expect(exported.profile.email).toBe(emailA);
      expect(exported.profile.dateOfBirth).toBe('2000-05-10');
      expect(exported.profile.teacher).toBe(true);
      expect(exported.sessions).toHaveLength(1);
      expect(exported.parentLinks).toHaveLength(1);
      expect(exported.parentLinks[0].role).toBe('parent');
      expect(exported.adultNoticeAt).toBeNull();
      expectNoSecrets(exported, [userB, emailB, userC, emailC, sessionIdA, sessionIdB, fingerprint]);

      await expect(exportIdentity(db, emptyUser)).rejects.toThrow('Account is unavailable');
    });
  }, 30_000);

  it('exports only member A data from groups', async () => {
    await withServiceDb('groups', async db => {
      await db.query(
        `INSERT INTO groups(id,name,region) VALUES ($1,'Alpha','IN'),($2,'Beta','IN')`,
        [groupA, groupB],
      );

      await db.query(
        `INSERT INTO memberships(group_id,user_id,role,status)
         VALUES ($1,$2,'owner','active'),($3,$2,'member','removed'),($3,$4,'owner','active')`,
        [groupA, userA, groupB, userB],
      );

      await db.query(
        `INSERT INTO group_invites(group_id,channel,recipient,token_hash)
         VALUES ($1,'email',$2,$3)`,
        [groupA, emailB, fingerprint],
      );

      await db.query(
        `INSERT INTO group_join_approvals(group_id,user_id,status,decided_by,decided_at)
         VALUES ($1,$2,'approved',$3,now())`,
        [groupA, userA, userB],
      );

      const exported = await exportGroups(db, userA);

      expect(exported.circles).toHaveLength(2);
      expect(exported.joinRequests).toHaveLength(1);
      expect(exported.joinRequests[0].circleName).toBe('Alpha');
      expectNoSecrets(exported, [userB, emailB, fingerprint]);

      expect(await exportGroups(db, emptyUser)).toEqual({ circles: [], joinRequests: [], messages: [], chatReads: [] });
    });
  }, 30_000);

  it('exports only member A data from location', async () => {
    await withServiceDb('location', async db => {
      const shareA = randomUUID();
      const shareB = randomUUID();

      await db.query(
        `INSERT INTO location_shares(id,gid,uid,region,ends,stopped)
         VALUES ($1,$2,$3,'IN',now()+interval '10 minutes',false),
                ($4,$2,$5,'IN',now()+interval '10 minutes',false)`,
        [shareA, groupA, userA, shareB, userB],
      );

      await db.query(
        `INSERT INTO location_points(share,point,expires)
         VALUES ($1,$2,now()+interval '1 minute'),($3,$4,now()+interval '1 minute')`,
        [
          shareA,
          { latitude: 12.97, longitude: 77.59, capturedAt: '2026-12-25T10:00:00.000Z', sequence: 2 },
          shareB,
          { latitude: 13.0, longitude: 80.0, capturedAt: '2026-12-25T10:00:00.000Z', sequence: 1 },
        ],
      );

      await db.query(
        `INSERT INTO location_pins(gid,uid,region,position,expires)
         VALUES ($1,$2,'IN',$3,now()+interval '1 hour'),
                ($1,$2,'IN',$4,now()-interval '1 hour'),
                ($1,$5,'IN',$6,now()+interval '1 hour')`,
        [
          groupA,
          userA,
          { latitude: 12.97, longitude: 77.59, label: 'Gate' },
          { latitude: 12.98, longitude: 77.6, label: 'Old' },
          userB,
          { latitude: 13.0, longitude: 80.0, label: 'Secret' },
        ],
      );

      await db.query(
        `INSERT INTO location_arrival_alerts(
           share_id,group_id,owner_id,pin_id,destination,destination_label
         ) VALUES($1,$2,$3,$4,$5,'Snapshot gate'),($6,$2,$7,$8,$9,'Private gate')`,
        [
          shareA,
          groupA,
          userA,
          randomUUID(),
          { latitude: 12.96, longitude: 77.58 },
          shareB,
          userB,
          randomUUID(),
          { latitude: 13.01, longitude: 80.01 },
        ],
      );

      await db.query(
        `INSERT INTO location_requests(actor,operation,key,fingerprint,result)
         VALUES ($1,'pin',$2,$3,'{}'::jsonb)`,
        [userA, idempotencyKey, fingerprint],
      );

      const exported = await exportLocation(db, userA);

      expect(exported.shares).toHaveLength(1);
      expect(exported.currentPoints).toHaveLength(1);
      expect(exported.currentPoints[0].position).toEqual({
        latitude: 12.97,
        longitude: 77.59,
        capturedAt: '2026-12-25T10:00:00.000Z',
      });
      expect(exported.pins).toHaveLength(1);
      expect(exported.pins[0].position.label).toBe('Gate');
      expect(exported.arrivalAlerts).toHaveLength(1);
      expect(exported.arrivalAlerts[0].destination).toEqual({
        latitude: 12.96,
        longitude: 77.58,
      });
      expect(exported.arrivalAlerts[0].destinationLabel).toBe('Snapshot gate');
      expectNoSecrets(exported, [userB, idempotencyKey, fingerprint, 'Secret', 'Old']);

      expect(await exportLocation(db, emptyUser)).toEqual({
        shares: [],
        currentPoints: [],
        pins: [],
        arrivalAlerts: [],
      });
    });
  }, 30_000);

  it('exports only member A non-deleted photos from media', async () => {
    await withServiceDb('media', async db => {
      await db.query('INSERT INTO media.albums(group_id) VALUES ($1)', [groupA]);

      await db.query(
        `INSERT INTO media.photo_reservations(id,group_id,uploader_id,bytes,content_type,caption,object_key,upload_token,status,expires_at,idempotency_key,request_hash)
         VALUES ($1,$2,$3,1234,'image/jpeg','Mine',$4,$5,'ready',now()+interval '1 hour',$6,$7),
                ($8,$2,$3,5678,'image/png','Deleted',$9,$10,'deleted',now()+interval '1 hour',$11,$7),
                ($12,$2,$13,9999,'image/webp','Theirs',$14,$15,'ready',now()+interval '1 hour',$16,$7)`,
        [
          randomUUID(),
          groupA,
          userA,
          objectKey,
          secretToken,
          idempotencyKey,
          fingerprint,
          randomUUID(),
          objectKey + '-del',
          secretToken + '-del',
          idempotencyKey + '-del',
          randomUUID(),
          userB,
          objectKey + '-b',
          secretToken + '-b',
          idempotencyKey + '-b',
        ],
      );

      const exported = await exportMedia(db, userA);

      expect(exported.photos).toHaveLength(1);
      expect(exported.photos[0].caption).toBe('Mine');
      expect(exported.photos[0].bytes).toBe(1234);
      expectNoSecrets(exported, [userB, objectKey, secretToken, idempotencyKey, fingerprint, 'Deleted', 'Theirs']);

      expect(await exportMedia(db, emptyUser)).toEqual({ photos: [] });
    });
  }, 30_000);

  it('exports only member A data from notifications', async () => {
    await withServiceDb('notifications', async db => {
      await db.query(
        `INSERT INTO notifications(user_id,kind,title,group_id,is_read)
         VALUES ($1,'invite.created','Hello Ana',$2,false),($3,'invite.created','Hello Ben',$4,true)`,
        [userA, groupA, userB, groupB],
      );

      await db.query(
        `INSERT INTO notification_preferences(user_id,email_enabled,push_enabled,muted_group_ids)
         VALUES ($1,true,false,ARRAY[$2]::uuid[])`,
        [userA, groupA],
      );

      await db.query(
        `INSERT INTO notification_devices(device_id,user_id,platform,token)
         VALUES ($1,$2,'android',$3)`,
        [randomUUID(), userA, secretToken],
      );

      await db.query(
        `INSERT INTO notification_parent_locks(child_id,guardian_id,created_at)
         VALUES ($1,$2,'2026-12-29T10:00:00Z'),($2,$1,'2026-12-29T11:00:00Z'),
                ($3,$4,'2026-12-29T12:00:00Z')`,
        [userA, groupA, userB, groupB],
      );
      const exported = await exportNotifications(db, userA);

      expect(exported.notifications).toHaveLength(1);
      expect(exported.notifications[0].title).toBe('Hello Ana');
      expect(exported.preferences).toEqual({ email: true, push: false, mutedGroupIds: [groupA] });
      expect(exported.devices).toHaveLength(1);
      expect(exported.devices[0].platform).toBe('android');
      expect(exported.parentNotificationLocks).toHaveLength(2);
      expect(exported.parentNotificationLocks).toEqual(expect.arrayContaining([
        { childId: userA, createdAt: '2026-12-29T10:00:00.000Z' },
        { childId: groupA, createdAt: '2026-12-29T11:00:00.000Z' },
      ]));
      expect(JSON.stringify(exported.parentNotificationLocks)).not.toContain('guardianId');
      expectNoSecrets(exported, [userB, secretToken, 'Hello Ben']);

      expect(await exportNotifications(db, emptyUser)).toEqual({
        notifications: [],
        preferences: null,
        devices: [],
        parentNotificationLocks: [],
      });
    });
  }, 30_000);

  it('exports only member A data from expenses with bigint amounts as strings', async () => {
    await withServiceDb('expenses', async db => {
      const expenseA = randomUUID();
      const expenseB = randomUUID();

      await db.query('INSERT INTO expense_ledgers(group_id,currency) VALUES ($1,$2)', [
        groupA,
        'INR',
      ]);

      // Wrap expenses and shares in one transaction so the deferred share-total trigger passes.
      const client = await db.connect();

      try {
        await client.query('BEGIN');

        await client.query(
          `INSERT INTO expenses(id,group_id,actor_id,payer_id,description,total_minor,currency,idempotency_key,fingerprint)
           VALUES ($1,$2,$3,$4,'Shared dinner',1000,'INR',$5,$6),
                  ($7,$2,$4,$4,'Ben only',500,'INR',$8,$6)`,
          [expenseA, groupA, userA, userB, idempotencyKey, fingerprint, expenseB, idempotencyKey + '-b'],
        );

        await client.query(
          `INSERT INTO expense_shares(expense_id,user_id,amount_minor)
           VALUES ($1,$2,400),($1,$3,600),($4,$3,500)`,
          [expenseA, userA, userB, expenseB],
        );

        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      await db.query(
        `INSERT INTO expense_settlements(id,group_id,currency,from_user_id,to_user_id,amount_minor,status,idempotency_key,fingerprint)
         VALUES ($1,$2,'INR',$3,$4,400,'pending',$5,$6)`,
        [randomUUID(), groupA, userA, userB, idempotencyKey + '-s', fingerprint],
      );

      await db.query(
        `INSERT INTO expense_parent_payment_requests
         (id,group_id,currency,child_id,parent_id,to_user_id,amount_minor,status,idempotency_key,fingerprint)
         VALUES ($1,$2,'INR',$3,$4,$4,250,'pending',$5,$6),
                ($7,$2,'INR',$4,$3,$3,300,'declined',$8,$6)`,
        [randomUUID(),groupA,userA,userB,idempotencyKey+'-parent-a',fingerprint,
          randomUUID(),idempotencyKey+'-parent-b'],
      );

      const exported = await exportExpenses(db, userA);

      expect(exported.expenses).toHaveLength(1);
      expect(exported.expenses[0]).toMatchObject({
        id: expenseA,
        total: '1000',
        paidByMe: false,
        createdByMe: true,
        myShare: '400',
      });
      expect(exported.repayments).toHaveLength(1);
      expect(exported.repayments[0]).toMatchObject({
        amount: '400',
        direction: 'paid',
        status: 'pending',
        confirmedAt: null,
      });
      expect(exported.parentPaymentRequests).toHaveLength(2);
      expect(exported.parentPaymentRequests.find(item => item.direction === 'sent')).toMatchObject({
        circleId:groupA,currency:'INR',amount:'250',direction:'sent',status:'pending',decidedAt:null,
      });
      expect(exported.parentPaymentRequests.find(item => item.direction === 'received')).toMatchObject({
        circleId:groupA,currency:'INR',amount:'300',direction:'received',status:'declined',
      });
      expectNoSecrets(exported, [userB, idempotencyKey, fingerprint, 'Ben only']);

      expect(await exportExpenses(db, emptyUser)).toEqual({
        expenses: [], repayments: [], paymentReminders: [], parentPaymentRequests: [],
      });
    });
  }, 30_000);

  it('exports only member A calls from calls', async () => {
    await withServiceDb('calls', async db => {
      const callA = randomUUID();
      const callB = randomUUID();

      await db.query(
        `INSERT INTO calls(id,group_id,region,mode,status,started_by,callee_id,max_participants,expires_at)
         VALUES ($1,$2,'IN','audio','ended',$3,$4,2,now()+interval '1 hour'),
                ($5,$2,'IN','video','ended',$3,NULL,8,now()+interval '1 hour')`,
        [callA, groupA, userB, userA, callB],
      );

      await db.query('INSERT INTO call_declines(call_id,user_id) VALUES ($1,$2)', [callA, userA]);
      await db.query(
        `INSERT INTO call_receipts(actor,operation,key,hash,call_id) VALUES ($1,'start',$2,$3,$4)`,
        [userA, idempotencyKey, fingerprint, callA],
      );

      const exported = await exportCalls(db, userA);

      expect(exported.calls).toHaveLength(1);
      expect(exported.calls[0]).toMatchObject({
        id: callA,
        oneToOne: true,
        startedByMe: false,
      });
      expect(exported.calls[0].declinedAt).toBeTruthy();
      expectNoSecrets(exported, [userB, callB, idempotencyKey, fingerprint]);

      expect(await exportCalls(db, emptyUser)).toEqual({ calls: [] });
    });
  }, 30_000);

  it('exports only member A data from events', async () => {
    await withServiceDb('events', async db => {
      const eventA = randomUUID();
      const eventB = randomUUID();
      const pollA = randomUUID();
      const optA = randomUUID();

      await db.query(
        `INSERT INTO events(id,group_id,organizer_id,title,starts_at,time_zone,place)
         VALUES ($1,$2,$3,'Ana picnic',now()+interval '1 day','Asia/Kolkata','Park'),
                ($4,$2,$5,'Ben brunch',now()+interval '2 days','Asia/Kolkata','Cafe')`,
        [eventA, groupA, userA, eventB, userB],
      );

      await db.query(
        `INSERT INTO event_rsvps(event_id,user_id,choice) VALUES ($1,$2,'yes')`,
        [eventB, userA],
      );

      await db.query(
        `INSERT INTO event_idempotency(group_id,organizer_id,idempotency_key,request_hash,event_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [groupA, userA, idempotencyKey, fingerprint, eventA],
      );

      await db.query(
        `INSERT INTO group_polls(id,group_id,creator_id,question,closes_at)
         VALUES ($1,$2,$3,'Snack?',now()+interval '1 day')`,
        [pollA, groupA, userA],
      );

      await db.query(
        `INSERT INTO group_poll_options(poll_id,id,position,label) VALUES ($1,$2,0,'Cake')`,
        [pollA, optA],
      );

      await db.query(
        `INSERT INTO group_poll_votes(poll_id,user_id,option_id) VALUES ($1,$2,$3)`,
        [pollA, userA, optA],
      );

      // Ana, as circle owner, cancels Ben's event; Ben cancels one that Ana created.
      await db.query('UPDATE events SET cancelled_at=now(),cancelled_by=$2 WHERE id=$1', [eventB, userA]);
      await db.query('UPDATE events SET cancelled_at=now(),cancelled_by=$2 WHERE id=$1', [eventA, userB]);

      const exported = await exportEvents(db, userA);

      expect(exported.eventsCreated).toHaveLength(1);
      expect(exported.eventsCreated[0].title).toBe('Ana picnic');
      expect(exported.eventsCreated[0].cancelledAt).toBeTruthy();
      expect(exported.eventsCancelled).toEqual([
        { id: eventB, circleId: groupA, title: 'Ben brunch', cancelledAt: expect.any(String) },
      ]);
      expect(exported.replies).toHaveLength(1);
      expect(exported.replies[0]).toMatchObject({ eventId: eventB, eventTitle: 'Ben brunch', choice: 'yes' });
      expect(exported.pollsCreated).toHaveLength(1);
      expect(exported.votes).toHaveLength(1);
      expect(exported.votes[0]).toMatchObject({ question: 'Snack?', choice: 'Cake' });
      expectNoSecrets(exported, [userB, idempotencyKey, fingerprint]);

      expect(await exportEvents(db, emptyUser)).toEqual({
        eventsCreated: [],
        eventsCancelled: [],
        replies: [],
        pollsCreated: [],
        votes: [],
      });
    });
  }, 30_000);
});
