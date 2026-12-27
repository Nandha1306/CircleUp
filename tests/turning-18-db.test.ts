import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccountDeletions } from '../services/identity/src/deletions.js';
import { OutboxPublisher } from '../services/identity/src/events/publisher.js';
import { OutboxRepository, enqueueRevocation } from '../services/identity/src/events/repository.js';
import { memberExport } from '../services/identity/src/export.js';
import { GuardianRepository } from '../services/identity/src/guardians/repository.js';
import { GuardianService } from '../services/identity/src/guardians/service.js';
import { announceNewAdults } from '../services/identity/src/guardians/turning-18.js';

const migrations = 'services/identity/migrations/';
const noticeMigration = '010_adult_notices.sql';
const at = (time: string) => Date.parse(time);

// A throwaway database, so the baseline can be tested and other test files cannot add candidates.
describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')('you are now 18 job', () => {
  const name = 'turning_18_' + randomBytes(6).toString('hex');
  const parent = randomUUID();
  const early = { already: randomUUID(), birthdayToday: randomUUID(), birthdayTomorrow: randomUUID() };
  let admin: pg.Pool;
  let db: pg.Pool;
  const closed = new Set<Promise<void>>();

  async function addAccount(id: string, dateOfBirth: string) {
    await db.query(
      `INSERT INTO identity.accounts(id,email,email_verified_at,display_name,date_of_birth,region,consent_version,registration_policy_version)
       VALUES ($1,$2,now(),'Person',$3,'IN','v1',1)`,
      [id, id + '@example.test', dateOfBirth],
    );
  }

  /** Give a teen a parent link; an ended link is history that must still count. */
  async function addLink(childId: string, status = 'ACTIVE') {
    await db.query(
      `INSERT INTO identity.guardian_links(id,child_id,guardian_email,guardian_id,status,created_at,expires_at)
       VALUES ($1,$2,$3,$4,$5,now(),now())`,
      [randomUUID(), childId, parent + '@example.test', parent, status],
    );
  }

  async function teen(dateOfBirth: string, status?: string): Promise<string> {
    const id = randomUUID();
    await addAccount(id, dateOfBirth);
    await addLink(id, status);
    return id;
  }

  /** Every "now 18" event written for one member. */
  async function events(userId: string) {
    const { rows } = await db.query(
      `SELECT payload FROM identity.event_outbox
       WHERE payload->>'type'='member.became_adult' AND payload->'data'->>'userId'=$1`,
      [userId],
    );
    return rows.map(row => row.payload);
  }

  beforeAll(async () => {
    const url = new URL(process.env.IDENTITY_DATABASE_URL!);
    admin = new pg.Pool({ connectionString: url.href });
    await admin.query(`CREATE DATABASE "${name}"`);
    url.pathname = '/' + name;
    db = new pg.Pool({ connectionString: url.href });
    db.on('connect', client => {
      closed.add(new Promise<void>(resolve => client.once('end', () => resolve())));
    });

    const files = readdirSync(migrations).sort();
    const older = files.filter(file => file < noticeMigration);
    for (const file of older) await db.query(readFileSync(migrations + file, 'utf8'));

    // Members who exist before this feature is deployed.
    const { rows: [day] } = await db.query<{ today: string; tomorrow: string }>(
      `SELECT ((now() AT TIME ZONE 'UTC')::date - interval '18 years')::date::text AS today,
              ((now() AT TIME ZONE 'UTC')::date + 1 - interval '18 years')::date::text AS tomorrow`,
    );
    await addAccount(parent, '1980-01-01');
    await addAccount(early.already, '1999-05-05');
    await addAccount(early.birthdayToday, day.today);
    await addAccount(early.birthdayTomorrow, day.tomorrow);
    for (const id of Object.values(early)) await addLink(id);

    for (const file of files.filter(file => file >= noticeMigration)) {
      await db.query(readFileSync(migrations + file, 'utf8'));
    }
  }, 60_000);

  beforeEach(async () => {
    // Each test starts with nobody waiting; the baseline rows stay.
    await db.query('DELETE FROM identity.accounts WHERE id<>ALL($1::uuid[])', [
      [parent, ...Object.values(early)],
    ]);
  });

  afterAll(async () => {
    await db?.end();
    // PostgreSQL refuses to drop a database while a connection is still closing.
    await Promise.all(closed);
    await admin?.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin?.end();
  });

  it('gives members who were already 18 at deployment no late notice', async () => {
    const { rows } = await db.query('SELECT account_id,event_id FROM identity.adult_notices');
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      { account_id: early.already, event_id: null },
      { account_id: early.birthdayToday, event_id: null },
    ]));

    expect(await announceNewAdults(db)).toBe(0);
    // The one who was still 17 is announced later.
    expect(await announceNewAdults(db, Date.now() + 2 * 24 * 60 * 60_000)).toBe(1);
    expect(await events(early.already)).toEqual([]);
    expect(await events(early.birthdayToday)).toEqual([]);
    expect(await events(early.birthdayTomorrow)).toHaveLength(1);
  });

  it('announces at midnight UTC on the birthday, when the parent loses access', async () => {
    const id = await teen('2008-03-10');
    const parentSees = async (now: number) =>
      (await new GuardianService(new GuardianRepository(db), () => now).children(parent))
        .some(child => child.id === id);

    const before = at('2026-03-09T23:59:59.999Z');
    expect(await announceNewAdults(db, before)).toBe(0);
    expect(await parentSees(before)).toBe(true);

    const birthday = at('2026-03-10T00:00:00Z');
    expect(await announceNewAdults(db, birthday)).toBe(1);
    expect(await parentSees(birthday)).toBe(false);

    const [event] = await events(id);
    expect(event).toMatchObject({ source: 'identity', subject: id, data: { userId: id } });
    expect(Object.keys(event.data)).toEqual(['userId']);
    expect(JSON.stringify(event)).not.toContain('2008');
  });

  it('waits until 1 March for a birthday on 29 February', async () => {
    const id = await teen('2008-02-29');
    expect(await announceNewAdults(db, at('2026-02-28T23:59:59Z'))).toBe(0);
    expect(await announceNewAdults(db, at('2026-03-01T00:00:00Z'))).toBe(1);
    expect(await events(id)).toHaveLength(1);
  });

  it('writes one event after repeats, a restart and missed days', async () => {
    const id = await teen('2008-03-10');
    expect(await announceNewAdults(db, at('2026-03-15T08:00:00Z'))).toBe(1);

    for (const day of ['2026-03-15T08:01:00Z', '2026-03-16T08:00:00Z', '2027-03-10T00:00:00Z']) {
      expect(await announceNewAdults(db, at(day))).toBe(0);
    }
    expect(await events(id)).toHaveLength(1);
  });

  it('writes one event per member when several workers run at once', async () => {
    const teens = [];
    for (let count = 0; count < 12; count++) teens.push(await teen('2008-03-10'));

    const now = at('2026-03-10T09:00:00Z');
    const results = await Promise.all(Array.from({ length: 8 }, () => announceNewAdults(db, now)));

    expect(results.reduce((sum, count) => sum + count, 0)).toBe(12);
    for (const id of teens) expect(await events(id)).toHaveLength(1);
  });

  it('saves neither the record nor the event when the event cannot be written', async () => {
    const id = await teen('2008-03-10');
    const now = at('2026-03-10T09:00:00Z');
    await db.query(
      "ALTER TABLE identity.event_outbox ADD CONSTRAINT test_refuse CHECK (payload->>'type'<>'member.became_adult') NOT VALID");

    try {
      await expect(announceNewAdults(db, now)).rejects.toThrow('test_refuse');
      const saved = await db.query('SELECT 1 FROM identity.adult_notices WHERE account_id=$1', [id]);
      expect(saved.rowCount).toBe(0);
    } finally {
      await db.query('ALTER TABLE identity.event_outbox DROP CONSTRAINT test_refuse');
    }
    expect(await announceNewAdults(db, now)).toBe(1);
  });

  it('counts ended parent links but not people who never had one', async () => {
    const withdrawn = await teen('2008-03-10', 'WITHDRAWN');
    const registeredAsAdult = randomUUID();
    await addAccount(registeredAsAdult, '2008-03-10');

    expect(await announceNewAdults(db, at('2026-03-10T09:00:00Z'))).toBe(1);
    expect(await events(withdrawn)).toHaveLength(1);
    expect(await events(registeredAsAdult)).toEqual([]);
    // The parent is an adult with a link too, but on the other side of it.
    expect(await events(parent)).toEqual([]);
  });

  it('waits while an account is suspended or being deleted', async () => {
    const now = at('2026-03-10T09:00:00Z');
    const suspended = await teen('2008-03-10');
    const leaving = await teen('2008-03-10');
    const erasing = await teen('2008-03-10');
    const deletions = new AccountDeletions(db, () => now);

    await db.query('UPDATE identity.accounts SET suspended=true WHERE id=$1', [suspended]);
    await deletions.schedule(leaving);
    await deletions.schedule(erasing);
    await db.query("UPDATE identity.account_deletions SET status='ERASING' WHERE account_id=$1", [erasing]);
    expect(await announceNewAdults(db, now)).toBe(0);

    // A member who comes back still gets the notice, once.
    await db.query('UPDATE identity.accounts SET suspended=false WHERE id=$1', [suspended]);
    await deletions.cancel(leaving);
    expect(await announceNewAdults(db, now)).toBe(2);
    expect(await announceNewAdults(db, now)).toBe(0);
    expect(await events(erasing)).toEqual([]);
  });

  it('exports the record to its member and deletes it with the account', async () => {
    const id = await teen('2008-03-10');
    expect((await memberExport(db, id)).adultNoticeAt).toBeNull();
    await announceNewAdults(db, at('2026-03-10T09:00:00Z'));
    expect((await memberExport(db, id)).adultNoticeAt).toBe('2026-03-10T09:00:00.000Z');
    // A baseline member never got a notice.
    expect((await memberExport(db, early.already)).adultNoticeAt).toBeNull();

    await db.query('DELETE FROM identity.accounts WHERE id=$1', [id]);
    const left = await db.query('SELECT 1 FROM identity.adult_notices WHERE account_id=$1', [id]);
    expect(left.rowCount).toBe(0);
  });

  it('is sent by the existing publisher, while a sign-out still needs its session', async () => {
    const id = await teen('2008-03-10');
    await announceNewAdults(db, at('2026-03-10T09:00:00Z'));
    const sent: { type: string; subject: string }[] = [];
    const publisher = new OutboxPublisher(new OutboxRepository(db), {
      publish: async body => {
        sent.push(JSON.parse(body));
        return '1-0';
      },
    });

    while (await publisher.tick());
    expect(sent.filter(event => event.subject === id)).toHaveLength(1);
    for (const payload of [{ type: 'account.revoked' }, {}, { type: null }]) {
      await expect(db.query(
        'INSERT INTO identity.event_outbox(id,payload) VALUES($1,$2)', [randomUUID(), payload],
      )).rejects.toThrow('event_outbox_session_required');
    }
  });

  it('lets a sign-out pass many birthday events that were queued earlier', async () => {
    for (let count = 0; count < 25; count++) await teen('2008-03-10');
    expect(await announceNewAdults(db, at('2026-03-10T09:00:00Z'))).toBe(25);

    const signOut = randomUUID();
    const sessionId = randomUUID();
    const client = await db.connect();
    try {
      await enqueueRevocation(client, {
        id: signOut, type: 'account.revoked', version: 1, source: 'identity',
        occurredAt: new Date().toISOString(), subject: parent, requestId: 'test',
        data: { userId: parent, sessionId },
      });
    } finally {
      client.release();
    }

    const claims = await new OutboxRepository(db).claim();
    expect(claims).toHaveLength(10);
    expect(claims.map(claim => claim.id)).toContain(signOut);
  });
});
