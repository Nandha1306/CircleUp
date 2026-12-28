import { getPool } from '../db.js';
import { queueGroupChange } from '../../../../packages/events/producer.js';

// Create a new group and assign the creator as owner
/** Create a group, make the creator its owner and queue the change event. */
export async function createGroup(name: string, currency: string, userId: string, region: string) {
  // Obtain a database connection from the pool
  const client = await getPool().connect();

  try {
    // Start a database transaction
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");

    // Insert the group and return its details
    const result = await client.query(
      `INSERT INTO groups (name, currency, region)
             VALUES ($1, $2, $3)
             RETURNING id, name, currency, region, organization_id`,
      [name, currency, region],
    );

    // Get the newly created group
    const group = result.rows[0];

    const {
      rows: [policy],
    } = await client.query(
      "SELECT (settings->>'groupMin')::int AS min_size FROM group_effective_policy($1,$2)",
      [group.region, group.organization_id],
    );

    // Add the creator as the group owner
    await client.query(
      `INSERT INTO memberships (group_id, user_id, role)
             VALUES ($1, $2, 'owner')`,
      [group.id, userId],
    );

    await queueGroupChange(client, 'groups', group.id, { userId, action: 'joined', revision: 1 });
    // Save the transaction changes
    await client.query('COMMIT');

    // Return the created group with its initial status
    return {
      id: group.id,
      name: group.name,
      currency: group.currency,
      status: policy.min_size <= 1 ? 'active' : 'forming',
      ownerId: userId,
      memberCount: 1,
    };
  } catch (error) {
    // Undo the transaction if an error occurs
    await client.query('ROLLBACK');
    throw error;
  } finally {
    // Release the database connection back to the pool
    client.release();
  }
}

// Retrieve all groups where the user is an active member
/** Every group where the user is an active member. */
export async function listGroups(userId: string) {
  const result = await getPool().query(
    `SELECT
            g.id,
            g.name,
            g.currency,
            g.is_school AS school,

            -- Determine the group status based on member count
            CASE
                WHEN g.is_disabled THEN 'disabled'
                WHEN COUNT(m.user_id) >= (SELECT (settings->>'groupMin')::int FROM group_effective_policy(g.region,g.organization_id::text)) THEN 'active'
                ELSE 'forming'
            END AS status,

            -- Retrieve the owner ID and active member count
            owner.user_id AS "ownerId",
            COUNT(m.user_id)::int AS "memberCount"

        FROM groups g

        -- Find the active owner of the group
        JOIN memberships owner
            ON owner.group_id = g.id
            AND owner.role = 'owner'
            AND owner.status = 'active'

        -- Retrieve all active members of the group
        JOIN memberships m
            ON m.group_id = g.id
            AND m.status = 'active'

        -- A deleted circle is gone from the list; check the requester is an active member
        WHERE g.closed_at IS NULL AND EXISTS (
            SELECT 1
            FROM memberships um
            WHERE um.group_id = g.id
                AND um.user_id = $1
                AND um.status = 'active'
        )

        -- Group membership records and sort by newest group
        GROUP BY g.id, owner.user_id
        ORDER BY g.created_at DESC`,
    [userId],
  );

  // Return the list of matching groups
  return {
    items: result.rows,
  };
}

// Retrieve a specific group by its ID
/** One group, or null if the user is not an active member of it. */
export async function getGroupById(groupId: string, userId: string) {
  const result = await getPool().query(
    `SELECT
            g.id,
            g.name,
            g.currency,
            g.is_school AS school,

            -- Determine the current group status
            CASE
                WHEN g.is_disabled THEN 'disabled'
                WHEN COUNT(m.user_id) >= (SELECT (settings->>'groupMin')::int FROM group_effective_policy(g.region,g.organization_id::text)) THEN 'active'
                ELSE 'forming'
            END AS status,

            -- Retrieve the owner ID and active member count
            owner.user_id AS "ownerId",
            COUNT(m.user_id)::int AS "memberCount"

        FROM groups g

        -- Find the active owner of the group
        JOIN memberships owner
            ON owner.group_id = g.id
            AND owner.role = 'owner'
            AND owner.status = 'active'

        -- Retrieve all active members of the group
        JOIN memberships m
            ON m.group_id = g.id
            AND m.status = 'active'

        -- Filter the group using its ID
        WHERE g.id = $1 AND g.closed_at IS NULL

            -- Verify the requesting user's active membership
            AND EXISTS (
                SELECT 1
                FROM memberships um
                WHERE um.group_id = g.id
                    AND um.user_id = $2
                    AND um.status = 'active'
            )

        -- Combine membership records into a single group result
        GROUP BY g.id, owner.user_id`,
    [groupId, userId],
  );

  // Return the matching group or null if not found
  return result.rows[0] ?? null;
}
