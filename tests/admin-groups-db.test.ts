import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminActor } from '../packages/member-auth/admin.js';
import {
  AdminGroupError,
  listAdminGroups,
  moderateAdminGroup,
} from '../services/groups/src/admin-groups.js';

const { Pool } = pg;

function makeActor(grants: AdminActor['grants']): AdminActor {
  return {
    userId: randomUUID(),
    sessionId: randomUUID(),
    expiresAt: Date.now() + 60_000,
    grants,
  };
}

describe.skipIf(process.env.GROUPS_DB_TEST !== '1')(
  'Admin groups management with real PostgreSQL',
  () => {
    let pool: pg.Pool;
    const regionA = 'QA';
    const regionB = 'QB';
    const createdGroupIds: string[] = [];

    beforeAll(async () => {
      const connectionString = process.env.DATABASE_URL;
      if (!connectionString) throw new Error('DATABASE_URL is required');
      pool = new Pool({ connectionString });
    });

    afterAll(async () => {
      if (createdGroupIds.length > 0) {
        await pool.query('DELETE FROM memberships WHERE group_id = ANY($1::uuid[])', [createdGroupIds]);
        await pool.query('DELETE FROM groups WHERE id = ANY($1::uuid[])', [createdGroupIds]);
      }
      await pool.end();
    });

    async function seedGroup(options: {
      name: string;
      region: string;
      activeMembers: number;
    }): Promise<{ groupId: string; ownerId: string }> {
      const groupId = randomUUID();
      const ownerId = randomUUID();
      createdGroupIds.push(groupId);

      await pool.query(
        `INSERT INTO groups (id, name, currency, region)
         VALUES ($1, $2, 'INR', $3)`,
        [groupId, options.name, options.region],
      );

      if (options.activeMembers >= 1) {
        await pool.query(
          `INSERT INTO memberships (group_id, user_id, role, status)
           VALUES ($1, $2, 'owner', 'active')`,
          [groupId, ownerId],
        );
      }

      for (let i = 1; i < options.activeMembers; i++) {
        await pool.query(
          `INSERT INTO memberships (group_id, user_id, role, status)
           VALUES ($1, $2, 'member', 'active')`,
          [groupId, randomUUID()],
        );
      }

      return { groupId, ownerId };
    }

    it('enforces regional scope and pagination on listAdminGroups', async () => {
      const g1 = await seedGroup({ name: 'RegionA-1', region: regionA, activeMembers: 2 });
      const g2 = await seedGroup({ name: 'RegionA-2', region: regionA, activeMembers: 2 });
      await seedGroup({ name: 'RegionB-1', region: regionB, activeMembers: 2 });

      const regionalReader = makeActor([{ domain: 'groups.read', type: 'region', id: regionA }]);
      const page1 = await listAdminGroups(pool, regionalReader, { limit: 1 });
      expect(page1.items.length).toBe(1);
      expect(page1.nextCursor).toBeTruthy();

      const page2 = await listAdminGroups(pool, regionalReader, {
        limit: 10,
        cursor: page1.nextCursor,
      });
      const allIds = [...page1.items, ...page2.items].map(g => g.id);
      expect(allIds).toContain(g1.groupId);
      expect(allIds).toContain(g2.groupId);
      expect(allIds.length).toBe(2);
    });

    it('keeps every row when page cursors share a PostgreSQL microsecond timestamp', async () => {
      const groups = await Promise.all(
        [1, 2, 3].map(index =>
          seedGroup({ name: `MicrosecondCursor-${index}`, region: 'QC', activeMembers: 1 }),
        ),
      );
      const groupIds = groups.map(group => group.groupId);
      await pool.query(
        `UPDATE groups
         SET created_at = '2026-06-07T08:09:10.123456Z'::timestamptz
         WHERE id = ANY($1::uuid[])`,
        [groupIds],
      );

      const reader = makeActor([{ domain: 'groups.read', type: 'region', id: 'QC' }]);
      const found: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await listAdminGroups(pool, reader, { cursor, limit: 1 });
        found.push(...page.items.map(group => group.id));
        cursor = page.nextCursor;
        pages++;
      } while (cursor && pages < 5);

      expect(found).toHaveLength(3);
      expect(new Set(found)).toEqual(new Set(groupIds));
    });

    it('denies out-of-scope moderation without leaking group details', async () => {
      const { groupId } = await seedGroup({
        name: 'SecretRegionB',
        region: regionB,
        activeMembers: 2,
      });
      const regionalMod = makeActor([{ domain: 'groups.moderate', type: 'region', id: regionA }]);

      await expect(
        moderateAdminGroup(pool, regionalMod, {
          groupId,
          idempotencyKey: randomUUID(),
          action: 'disable',
          reason: 'Out of scope test',
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: 'ADMIN_REQUIRED' });
    });

    it('disables and restores transactionally with audit, idempotency, and forming status', async () => {
      // groupMin default is 2, so 1 active member => forming when restored
      const { groupId, ownerId } = await seedGroup({
        name: 'FormingGroup',
        region: regionA,
        activeMembers: 1,
      });
      const globalMod = makeActor([{ domain: 'groups.moderate', type: 'global' }]);
      const disableKey = randomUUID();

      const disabled = await moderateAdminGroup(pool, globalMod, {
        groupId,
        idempotencyKey: disableKey,
        action: 'disable',
        reason: 'Safety review',
      });
      expect(disabled.statusCode).toBe(200);
      expect(disabled.body.status).toBe('disabled');
      expect(disabled.body.ownerId).toBe(ownerId);
      expect(disabled.body.memberCount).toBe(1);
      const disabledState = await pool.query<{ is_disabled: boolean }>(
        'SELECT is_disabled FROM groups WHERE id = $1',
        [groupId],
      );
      expect(disabledState.rows[0]?.is_disabled).toBe(true);

      // Identical retry returns cached response without duplicate audit row
      const retry = await moderateAdminGroup(pool, globalMod, {
        groupId,
        idempotencyKey: disableKey,
        action: 'disable',
        reason: 'Safety review',
      });
      expect(retry.statusCode).toBe(200);
      expect(retry.body.status).toBe('disabled');

      // Conflicting payload with same idempotency key returns 409
      await expect(
        moderateAdminGroup(pool, globalMod, {
          groupId,
          idempotencyKey: disableKey,
          action: 'restore',
          reason: 'Safety review',
        }),
      ).rejects.toThrow(AdminGroupError);

      // Restore sets is_disabled = false and recomputes status = 'forming' (1 < groupMin)
      const restored = await moderateAdminGroup(pool, globalMod, {
        groupId,
        idempotencyKey: randomUUID(),
        action: 'restore',
        reason: 'Review cleared',
      });
      expect(restored.statusCode).toBe(200);
      expect(restored.body.status).toBe('forming');
      const restoredState = await pool.query<{ is_disabled: boolean }>(
        'SELECT is_disabled FROM groups WHERE id = $1',
        [groupId],
      );
      expect(restoredState.rows[0]?.is_disabled).toBe(false);

      const { rows: audits } = await pool.query(
        'SELECT action, reason FROM group_moderation_audit WHERE group_id = $1 ORDER BY created_at ASC',
        [groupId],
      );
      expect(audits).toEqual([
        { action: 'disable', reason: 'Safety review' },
        { action: 'restore', reason: 'Review cleared' },
      ]);
    });

    it('serializes concurrent moderation requests cleanly', async () => {
      const { groupId } = await seedGroup({
        name: 'ConcurrentGroup',
        region: regionA,
        activeMembers: 2,
      });
      const globalMod = makeActor([{ domain: 'groups.moderate', type: 'global' }]);

      const [r1, r2] = await Promise.all([
        moderateAdminGroup(pool, globalMod, {
          groupId,
          idempotencyKey: randomUUID(),
          action: 'disable',
          reason: 'Concurrent 1',
        }),
        moderateAdminGroup(pool, globalMod, {
          groupId,
          idempotencyKey: randomUUID(),
          action: 'restore',
          reason: 'Concurrent 2',
        }),
      ]);

      expect(r1.statusCode).toBe(200);
      expect(r2.statusCode).toBe(200);

      const { rows: audits } = await pool.query(
        'SELECT count(*)::int AS cnt FROM group_moderation_audit WHERE group_id = $1',
        [groupId],
      );
      expect(audits[0]?.cnt).toBe(2);
    });

    it('preserves memberships, roles, and ownership across disable and restore', async () => {
      const { groupId, ownerId } = await seedGroup({
        name: 'PreserveMembersGroup',
        region: regionA,
        activeMembers: 3,
      });
      const globalMod = makeActor([{ domain: 'groups.moderate', type: 'global' }]);

      await moderateAdminGroup(pool, globalMod, {
        groupId,
        idempotencyKey: randomUUID(),
        action: 'disable',
        reason: 'Temporary hold',
      });
      const restored = await moderateAdminGroup(pool, globalMod, {
        groupId,
        idempotencyKey: randomUUID(),
        action: 'restore',
        reason: 'Hold lifted',
      });

      expect(restored.body.status).toBe('active');
      expect(restored.body.ownerId).toBe(ownerId);
      expect(restored.body.memberCount).toBe(3);

      const { rows: members } = await pool.query(
        'SELECT user_id, role, status FROM memberships WHERE group_id = $1 ORDER BY role DESC',
        [groupId],
      );
      expect(members.length).toBe(3);
      expect(members.every(m => m.status === 'active')).toBe(true);
      expect(members.filter(m => m.role === 'owner').length).toBe(1);
    });
  },
);
