import { getPool } from '../db.js';

export async function createGroup(
    name: string,
    currency: string,
    userId: string,
    region: string,
    groupMin: number
) {
    const client = await getPool().connect();

    try {
        await client.query('BEGIN');

        const result = await client.query(
            `INSERT INTO groups (name, currency, region)
             VALUES ($1, $2, $3)
             RETURNING id, name, currency`,
            [name, currency, region]
        );

        const group = result.rows[0];

        await client.query(
            `INSERT INTO memberships (group_id, user_id, role)
             VALUES ($1, $2, 'owner')`,
            [group.id, userId]
        );

        await client.query('COMMIT');

        return {
            id: group.id,
            name: group.name,
            currency: group.currency,
            status: groupMin <= 1 ? 'active' : 'forming',
            ownerId: userId,
            memberCount: 1
        };

    } catch (error) {
        await client.query('ROLLBACK');
        throw error;

    } finally {
        client.release();
    }
}
export async function listGroups(
    userId: string,
    groupMin: number
) {
    const result = await getPool().query(
        `SELECT
            g.id,
            g.name,
            g.currency,
            CASE
                WHEN g.is_disabled THEN 'disabled'
                WHEN COUNT(m.user_id) >= $2 THEN 'active'
                ELSE 'forming'
            END AS status,
            owner.user_id AS "ownerId",
            COUNT(m.user_id)::int AS "memberCount"

        FROM groups g

        JOIN memberships owner
            ON owner.group_id = g.id
            AND owner.role = 'owner'
            AND owner.status = 'active'

        JOIN memberships m
            ON m.group_id = g.id
            AND m.status = 'active'

        WHERE EXISTS (
            SELECT 1
            FROM memberships um
            WHERE um.group_id = g.id
                AND um.user_id = $1
                AND um.status = 'active'
        )

        GROUP BY g.id, owner.user_id
        ORDER BY g.created_at DESC`,
        [userId, groupMin]
    );

    return {
        items: result.rows
    };
}
export async function getGroupById(
    groupId: string,
    userId: string,
    groupMin: number
) {
    const result = await getPool().query(
        `SELECT
            g.id,
            g.name,
            g.currency,
            CASE
                WHEN g.is_disabled THEN 'disabled'
                WHEN COUNT(m.user_id) >= $3 THEN 'active'
                ELSE 'forming'
            END AS status,
            owner.user_id AS "ownerId",
            COUNT(m.user_id)::int AS "memberCount"

        FROM groups g

        JOIN memberships owner
            ON owner.group_id = g.id
            AND owner.role = 'owner'
            AND owner.status = 'active'

        JOIN memberships m
            ON m.group_id = g.id
            AND m.status = 'active'

        WHERE g.id = $1
            AND EXISTS (
                SELECT 1
                FROM memberships um
                WHERE um.group_id = g.id
                    AND um.user_id = $2
                    AND um.status = 'active'
            )

        GROUP BY g.id, owner.user_id`,
        [groupId, userId, groupMin]
    );

    return result.rows[0] ?? null;
}