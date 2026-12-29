import { randomBytes, createHash } from 'node:crypto';
import { getPool } from '../db.js';
import { rosterEmails } from '../../../../packages/groups-ui/roster.js';
import { queueInviteEmail, type InviteEmailStatus } from '../invite-emails.js';
import { queueGroupChange } from '../../../../packages/events/producer.js';

/** Reject a bad roster with a 400 and a readable message. */
function invalid(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

/** Create invitations only. Existing join checks remain the authority for membership and age. */
export async function createRosterGroup(
  name: string,
  roster: string,
  owner: { id: string; email: string },
  region: string,
  school = false,
) {
  let emails: string[];

  try {
    emails = rosterEmails(roster);
  } catch (error) {
    invalid(error instanceof Error ? error.message : 'Invalid roster');
  }

  if (emails.includes(owner.email.toLowerCase())) {
    invalid('The owner is already a member. Remove their email from the roster.');
  }

  const client = await getPool().connect();

  try {
    await client.query('BEGIN');
    // Keep the capacity decision consistent with concurrent scoped policy edits.
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtext('groups:scoped-policy'))");

    const {
      rows: [group],
    } = await client.query(
      `INSERT INTO groups(name,currency,region,is_school) VALUES($1,'INR',$2,$3)
       RETURNING id,name,currency,region,organization_id`,
      [name.trim(), region, school],
    );

    const {
      rows: [policy],
    } = await client.query(
      `SELECT (settings->>'groupMin')::int AS min_size,
              (settings->>'groupMax')::int AS max_size
       FROM group_effective_policy($1,$2)`,
      [group.region, group.organization_id],
    );

    if (!policy) throw Object.assign(new Error('Group policy unavailable'), { statusCode: 503 });

    if (emails.length + 1 > policy.max_size) {
      invalid('The roster and owner exceed the current maximum group size.');
    }

    await client.query("INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'owner')", [
      group.id,
      owner.id,
    ]);

    const invitations: {
      email: string;
      id: string;
      expiresAt: string;
      link: string;
      emailStatus: InviteEmailStatus;
    }[] = [];

    for (const email of emails) {
      // The link carries the token; the database keeps only its hash.
      const token = randomBytes(32).toString('hex');

      const {
        rows: [invite],
      } = await client.query(
        "INSERT INTO group_invites(group_id,channel,recipient,token_hash) VALUES($1,'email',$2,$3) RETURNING id,expires_at",
        [group.id, email, createHash('sha256').update(token).digest('hex')],
      );

      invitations.push({
        email,
        id: invite.id,
        expiresAt: new Date(invite.expires_at).toISOString(),
        link: '/join#' + token,
        emailStatus: 'off',
      });
    }

    // Email in a fixed address order, so two rosters with the same people cannot block each other.
    for (const invitation of [...invitations].sort((a, b) => (a.email < b.email ? -1 : 1))) {
      invitation.emailStatus = await queueInviteEmail(
        client,
        group.id,
        invitation.id,
        invitation.email,
      );
    }

    await queueGroupChange(client, 'groups', group.id, {
      userId: owner.id,
      action: 'joined',
      revision: 1,
    });

    await client.query('COMMIT');

    return {
      group: {
        id: group.id,
        name: group.name,
        currency: group.currency,
        ownerId: owner.id,
        memberCount: 1,
        status: policy.min_size <= 1 ? 'active' : 'forming',
      },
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
