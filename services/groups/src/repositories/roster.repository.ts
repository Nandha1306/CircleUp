import { randomBytes, createHash } from 'node:crypto';
import { getPool } from '../db.js';
import { rosterEmails } from '../../../../packages/groups-ui/roster.js';
import { queueGroupChange } from '../../../../packages/events/producer.js';

function invalid(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

/** Create invitations only. Existing join checks remain the authority for membership and age. */
export async function createRosterGroup(
  name: string,
  roster: string,
  owner: { id: string; email: string },
) {
  let emails: string[];
  try {
    emails = rosterEmails(roster);
  } catch (error) {
    invalid(error instanceof Error ? error.message : 'Invalid roster');
  }

  if (emails.includes(owner.email.toLowerCase())) invalid('The owner is already a member. Remove their email from the roster.');
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const { rows: [policy] } = await client.query(
      'SELECT min_size,max_size FROM group_policy WHERE singleton FOR SHARE',
    );
    if (!policy) throw Object.assign(new Error('Group policy unavailable'), { statusCode: 503 });
    if (emails.length + 1 > policy.max_size) invalid('The roster and owner exceed the current maximum group size.');

    const { rows: [group] } = await client.query(
      "INSERT INTO groups(name,currency,region) VALUES($1,'INR','IN') RETURNING id,name,currency",
      [name.trim()],
    );
    await client.query(
      "INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'owner')",
      [group.id, owner.id],
    );

    const invitations: { email: string; id: string; expiresAt: string; link: string }[] = [];
    for (const email of emails) {
      const token = randomBytes(32).toString('hex');
      const { rows: [invite] } = await client.query(
        "INSERT INTO group_invites(group_id,channel,recipient,token_hash) VALUES($1,'email',$2,$3) RETURNING id,expires_at",
        [group.id, email, createHash('sha256').update(token).digest('hex')],
      );
      invitations.push({ email, id: invite.id, expiresAt: new Date(invite.expires_at).toISOString(), link: '/join#' + token });
    }

    await queueGroupChange(client, 'groups', group.id, { userId: owner.id, action: 'joined', revision: 1 });
    await client.query('COMMIT');
    return {
      group: { ...group, ownerId: owner.id, memberCount: 1, status: policy.min_size <= 1 ? 'active' : 'forming' },
      invitations,
      delivery: 'manual' as const,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
