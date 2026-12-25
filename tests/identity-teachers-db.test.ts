import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ProfileService } from '../services/identity/src/profile.js';
import { PostgresProfileRepository } from '../services/identity/src/profile-repository.js';
import { createIdentityPool } from '../services/identity/src/registration/database.js';
import { migrateIdentity } from '../services/identity/src/registration/migrate.js';
import { TeacherService } from '../services/identity/src/teachers.js';

describe.skipIf(process.env.IDENTITY_DB_TEST !== '1')('teacher accounts', () => {
  const adminId = randomUUID();
  const fixedNow = Date.parse('2026-12-25T12:00:00Z');
  const emails: string[] = [];
  let pool: ReturnType<typeof createIdentityPool>;
  let teachers: TeacherService;
  let profiles: ProfileService;

  /** Create a unique account row directly in PostgreSQL and track it for cleanup. */
  async function insertAccount(displayName: string, dateOfBirth: string) {
    const id = randomUUID();
    const local = `teacher-${randomUUID()}`;
    const email = `${local}@example.test`;
    emails.push(email);

    await pool.query(
      `INSERT INTO identity.accounts(
         id, email, email_verified_at, display_name, date_of_birth,
         region, consent_version, registration_policy_version
       )
       VALUES($1, $2, now(), $3, $4, 'IN', 'v1', 1)`,
      [id, email, displayName, dateOfBirth],
    );

    return { id, local, email, displayName };
  }

  /** Read the ordered audit actions recorded for one account. */
  async function changes(accountId: string) {
    const result = await pool.query<{ action: string }>(
      'SELECT action FROM identity.teacher_changes WHERE account_id=$1 ORDER BY created_at, id',
      [accountId],
    );

    return result.rows.map(row => row.action);
  }

  beforeAll(async () => {
    pool = createIdentityPool();
    await migrateIdentity(pool);
    teachers = new TeacherService(pool, () => fixedNow);
    profiles = new ProfileService(new PostgresProfileRepository(pool));
  });

  afterAll(async () => {
    if (!pool) return;

    try {
      await pool.query('DELETE FROM identity.accounts WHERE email=ANY($1::text[])', [emails]);
    } finally {
      await pool.end();
    }
  });

  it('grants, repeats safely, removes and keeps audit history accurate', async () => {
    const adult = await insertAccount('Teacher One', '1990-01-01');

    expect((await profiles.read(adult.id)).teacher).toBe(false);

    const granted = await teachers.set(adminId, adult.email, true, 'req-grant-1');
    expect(granted).toEqual({
      id: adult.id,
      email: adult.email,
      displayName: adult.displayName,
      teacher: true,
    });
    expect((await profiles.read(adult.id)).teacher).toBe(true);
    expect(await teachers.list()).toContainEqual({
      id: adult.id,
      email: adult.email,
      displayName: adult.displayName,
    });

    await teachers.set(adminId, adult.email, true, 'req-grant-2');
    expect(await changes(adult.id)).toEqual(['GRANTED']);

    const removed = await teachers.set(adminId, adult.email, false, 'req-remove-1');
    expect(removed.teacher).toBe(false);
    expect((await profiles.read(adult.id)).teacher).toBe(false);
    expect((await teachers.list()).some(item => item.id === adult.id)).toBe(false);

    await teachers.set(adminId, adult.email, false, 'req-remove-2');
    expect(await changes(adult.id)).toEqual(['GRANTED', 'REMOVED']);
  });

  it('records one history row when two grants run at the same time', async () => {
    const adult = await insertAccount('Race Teacher', '1988-05-10');

    const results = await Promise.all([
      teachers.set(adminId, adult.email, true, 'req-race-1'),
      teachers.set(adminId, adult.email, true, 'req-race-2'),
    ]);

    expect(results.every(result => result.teacher)).toBe(true);
    expect(await changes(adult.id)).toEqual(['GRANTED']);
  });

  it('refuses granting teacher access to someone under 18 and rejects unknown emails', async () => {
    const teen = await insertAccount('Young Member', '2010-01-01');

    await expect(teachers.set(adminId, teen.email, true, 'req-teen')).rejects.toMatchObject({
      status: 409,
      code: 'ADULT_REQUIRED',
    });
    expect((await profiles.read(teen.id)).teacher).toBe(false);
    expect(await changes(teen.id)).toEqual([]);

    const missing = `${randomUUID()}@example.test`;
    await expect(teachers.set(adminId, missing, true, 'req-missing')).rejects.toMatchObject({
      status: 404,
      code: 'ACCOUNT_NOT_FOUND',
    });
  });

  it('normalises email spacing and domain case and keeps teacher true after rename', async () => {
    const adult = await insertAccount('Before Rename', '1992-03-04');

    const result = await teachers.set(adminId, `  ${adult.local}@EXAMPLE.TEST  `, true, 'req-norm');
    expect(result.id).toBe(adult.id);
    expect(result.teacher).toBe(true);

    const renamed = await profiles.rename(adult.id, 'After Rename');
    expect(renamed).toMatchObject({
      id: adult.id,
      displayName: 'After Rename',
      teacher: true,
    });
    expect(await teachers.list()).toContainEqual({
      id: adult.id,
      email: adult.email,
      displayName: 'After Rename',
    });
  });
});
