import type { Pool, PoolClient } from 'pg';

/** The one Identity question Notifications is allowed to ask for this feature. */
export interface GuardianChecker {
  checkGuardian(guardianId: string, childId: string): Promise<boolean>;
}

export type PreferenceValues = {
  email: boolean;
  push: boolean;
  mutedGroupIds: string[];
};

export type PreferenceState = PreferenceValues & { lockedByParent?: boolean };
export type ParentLockState = { enabledByMe: boolean; enabled: boolean };

export class ParentLockError extends Error {
  constructor(readonly code: 'guardian_required' | 'preferences_locked' | 'identity_unavailable') {
    super(code);
  }
}

async function beginMemberChange(db: PoolClient, childId: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('notifications:parent-lock:' || $1))", [childId]);
}

async function activeGuardians(
  db: PoolClient,
  childId: string,
  identity?: GuardianChecker,
): Promise<string[]> {
  const { rows } = await db.query<{ guardian_id: string }>(
    'SELECT guardian_id FROM notification_parent_locks WHERE child_id=$1 ORDER BY guardian_id',
    [childId],
  );

  if (!rows.length) return [];
  if (!identity) throw new ParentLockError('identity_unavailable');

  const active: string[] = [];
  for (const row of rows) {
    let current: boolean;
    try {
      current = await identity.checkGuardian(row.guardian_id, childId);
    } catch {
      throw new ParentLockError('identity_unavailable');
    }

    if (current) active.push(row.guardian_id);
    else {
      // Remove a row as soon as Identity observes that this guardian link ended.
      await db.query(
        'DELETE FROM notification_parent_locks WHERE child_id=$1 AND guardian_id=$2',
        [childId, row.guardian_id],
      );
    }
  }

  return active;
}

async function saveEnabledDefaults(db: PoolClient, childId: string) {
  await db.query(
    `INSERT INTO notification_preferences(user_id,email_enabled,push_enabled,muted_group_ids)
     VALUES($1,true,true,'{}')
     ON CONFLICT(user_id) DO UPDATE SET email_enabled=true,push_enabled=true,updated_at=now()`,
    [childId],
  );
}

async function readValues(db: PoolClient, childId: string): Promise<PreferenceValues> {
  const { rows } = await db.query<PreferenceValues>(
    `SELECT email_enabled AS email,push_enabled AS push,muted_group_ids AS "mutedGroupIds"
     FROM notification_preferences WHERE user_id=$1`,
    [childId],
  );

  return rows[0] ?? { email: false, push: true, mutedGroupIds: [] };
}

async function transaction<T>(
  pool: Pool,
  childId: string,
  work: (db: PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await beginMemberChange(db, childId);
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

/** Read effective choices and materialize the on values while an active lock exists. */
export function readPreferenceState(
  pool: Pool,
  childId: string,
  identity?: GuardianChecker,
): Promise<PreferenceState> {
  return transaction(pool, childId, async db => {
    const guardians = await activeGuardians(db, childId, identity);
    if (guardians.length) await saveEnabledDefaults(db, childId);
    return {
      ...(await readValues(db, childId)),
      ...(guardians.length ? { lockedByParent: true } : {}),
    };
  });
}

/** Save a complete preference set under the same per-child lock as guardian actions. */
export function savePreferenceState(
  pool: Pool,
  childId: string,
  values: PreferenceValues,
  identity?: GuardianChecker,
): Promise<PreferenceState> {
  return transaction(pool, childId, async db => {
    const guardians = await activeGuardians(db, childId, identity);
    if (guardians.length && (!values.email || !values.push)) {
      throw new ParentLockError('preferences_locked');
    }

    await db.query(
      `INSERT INTO notification_preferences(user_id,email_enabled,push_enabled,muted_group_ids)
       VALUES($1,$2,$3,$4)
       ON CONFLICT(user_id) DO UPDATE SET email_enabled=excluded.email_enabled,
         push_enabled=excluded.push_enabled,muted_group_ids=excluded.muted_group_ids,updated_at=now()`,
      [childId, values.email, values.push, values.mutedGroupIds],
    );

    return {
      ...(await readValues(db, childId)),
      ...(guardians.length ? { lockedByParent: true } : {}),
    };
  });
}

async function requireGuardian(
  identity: GuardianChecker | undefined,
  guardianId: string,
  childId: string,
) {
  if (!identity) throw new ParentLockError('identity_unavailable');
  try {
    if (!(await identity.checkGuardian(guardianId, childId))) {
      throw new ParentLockError('guardian_required');
    }
  } catch (error) {
    if (error instanceof ParentLockError) throw error;
    throw new ParentLockError('identity_unavailable');
  }
}

/** Let one current guardian change only their own row, then report effective state. */
export function changeParentLock(
  pool: Pool,
  guardianId: string,
  childId: string,
  enabled: boolean,
  identity?: GuardianChecker,
): Promise<ParentLockState> {
  return transaction(pool, childId, async db => {
    await requireGuardian(identity, guardianId, childId);

    if (enabled) {
      await db.query(
        `INSERT INTO notification_parent_locks(child_id,guardian_id) VALUES($1,$2)
         ON CONFLICT(child_id,guardian_id) DO NOTHING`,
        [childId, guardianId],
      );
      await saveEnabledDefaults(db, childId);
    } else {
      await db.query(
        'DELETE FROM notification_parent_locks WHERE child_id=$1 AND guardian_id=$2',
        [childId, guardianId],
      );
    }

    const active = await activeGuardians(db, childId, identity);
    if (active.length) await saveEnabledDefaults(db, childId);
    const { rowCount } = await db.query(
      'SELECT 1 FROM notification_parent_locks WHERE child_id=$1 AND guardian_id=$2',
      [childId, guardianId],
    );

    return { enabledByMe: (rowCount ?? 0) > 0, enabled: active.length > 0 };
  });
}

/** Read only the caller's switch and whether any current guardian maintains a lock. */
export function parentLockState(
  pool: Pool,
  guardianId: string,
  childId: string,
  identity?: GuardianChecker,
): Promise<ParentLockState> {
  return transaction(pool, childId, async db => {
    await requireGuardian(identity, guardianId, childId);
    const active = await activeGuardians(db, childId, identity);
    const enabledByMe = active.includes(guardianId);
    if (active.length) await saveEnabledDefaults(db, childId);
    return { enabledByMe, enabled: active.length > 0 };
  });
}
