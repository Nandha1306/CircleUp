import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { validateEventEnvelope } from '../../../packages/events/contract.js';
import { producerEnabled } from '../../../packages/events/producer.js';
import { getPool } from './db.js';

/** At most this many invitation emails leave one circle in any 24 hours. */
export const INVITE_EMAILS_PER_CIRCLE_PER_DAY = 20;
/** At most this many invitation emails reach one address in any 24 hours, from all circles. */
export const INVITE_EMAILS_PER_RECIPIENT_PER_DAY = 5;

/** What the owner is told about the email for one invitation. */
export type InviteEmailStatus = 'queued' | 'limit_reached' | 'off';

/** Can this environment email this address? The local app without a provider reaches only @example.test. */
function canEmail(recipient: string): boolean {
  if (!producerEnabled()) return false;

  const setting = process.env.GROUPS_INVITE_EMAILS;

  return setting === '1' || (setting === 'local' && recipient.endsWith('@example.test'));
}

/**
 * Ask Notifications to email a saved invitation, in the same transaction that saved it.
 * The event carries ids only: never the address and never the private link.
 */
export async function queueInviteEmail(
  db: PoolClient,
  groupId: string,
  inviteId: string,
  recipient: string,
): Promise<InviteEmailStatus> {
  if (!canEmail(recipient)) return 'off';

  // The caller holds the circle. This also stops two circles from passing the address limit together.
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['groups:invite-email:' + recipient]);

  const {
    rows: [sent],
  } = await db.query<{ circle: number; recipient: number }>(
    `SELECT count(*) FILTER (WHERE group_id=$1)::int AS circle,
            count(*) FILTER (WHERE recipient=$2)::int AS recipient
     FROM group_invites
     WHERE (group_id=$1 OR (channel='email' AND recipient=$2))
       AND email_queued_at>clock_timestamp()-interval '24 hours'`,
    [groupId, recipient],
  );

  if (
    sent.circle >= INVITE_EMAILS_PER_CIRCLE_PER_DAY ||
    sent.recipient >= INVITE_EMAILS_PER_RECIPIENT_PER_DAY
  ) {
    return 'limit_reached';
  }

  await db.query('UPDATE group_invites SET email_queued_at=clock_timestamp() WHERE id=$1', [inviteId]);

  const event = {
    id: randomUUID(),
    type: 'invite.created',
    version: 1,
    source: 'groups',
    occurredAt: new Date().toISOString(),
    subject: groupId,
    requestId: randomUUID(),
    data: { groupId, inviteId, channel: 'email' },
  };

  validateEventEnvelope(event);
  await db.query('INSERT INTO group_event_outbox(id,payload) VALUES($1,$2)', [event.id, event]);

  return 'queued';
}

/** Address and circle name for one invitation, or undefined when it must not be emailed any more. */
export async function inviteEmail(
  inviteId: string,
): Promise<{ recipient: string; groupName: string; expiresAt: string } | undefined> {
  const {
    rows: [invite],
  } = await getPool().query<{ recipient: string; groupName: string; expiresAt: Date }>(
    `SELECT i.recipient,g.name AS "groupName",i.expires_at AS "expiresAt"
     FROM group_invites i JOIN groups g ON g.id=i.group_id
     WHERE i.id=$1 AND i.channel='email' AND i.email_queued_at IS NOT NULL
       AND i.decision IS NULL AND i.expires_at>clock_timestamp() AND NOT g.is_disabled`,
    [inviteId],
  );

  return invite && { ...invite, expiresAt: invite.expiresAt.toISOString() };
}
