import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { ABSENT_SECONDS, endInTransaction, onLiveCall } from './calls.js';
import { fail } from './errors.js';
import type { LiveKit, RoomEvent } from './livekit.js';

export const webhookPath = '/v1/calls/livekit/webhook';

// How long a person who left may take to come back.
const RETURN_SECONDS = 10;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Someone connected: note it, or disconnect them again if Calls never let them in. */
async function joined(pool: Pool, liveKit: LiveKit, callId: string, userId: string): Promise<void> {
  // joinCall saves the person before it gives out a token, so a missing row is a real "no".
  const allowed = await pool.query(
    `UPDATE call_participants SET last_seen_at=now()
     WHERE call_id=$1 AND user_id=$2 AND left_at IS NULL
     AND EXISTS (SELECT 1 FROM calls WHERE id=$1 AND status<>'ended')`,
    [callId, userId],
  );

  if (!allowed.rowCount) await liveKit.removeParticipant(callId, userId);
}

/**
 * Someone disconnected on purpose: let the sweeper mark them left sooner.
 * Not at once, because the LiveKit client sends the same message when it only reconnects.
 */
async function left(pool: Pool, callId: string, userId: string, at: Date): Promise<void> {
  // Someone who pressed Join after this message was sent keeps the full waiting time.
  await pool.query(
    `UPDATE call_participants SET last_seen_at=LEAST(last_seen_at,now()-make_interval(secs=>$4))
     WHERE call_id=$1 AND user_id=$2 AND left_at IS NULL AND joined_at<$3`,
    [callId, userId, at, ABSENT_SECONDS - RETURN_SECONDS],
  );
}

/** The room is gone for good, because a room is never created twice: end its call. */
async function finished(pool: Pool, callId: string): Promise<void> {
  await onLiveCall(pool, callId, (db, call) => endInTransaction(db, call, 'empty', randomUUID()));
  await pool.query(`UPDATE calls SET room_deleted=true WHERE id=$1 AND status='ended'`, [callId]);
}

/** Apply one verified message; the same message twice, or out of order, does no harm. */
export async function applyRoomEvent(
  pool: Pool,
  liveKit: LiveKit,
  event: RoomEvent,
): Promise<void> {
  const { type, room, userId, reason, at } = event;

  if (!uuid.test(room)) return;
  if (type === 'room_finished') return finished(pool, room);
  if (!userId || !uuid.test(userId)) return;
  if (type === 'participant_joined') return joined(pool, liveKit, room, userId);

  // A lost connection keeps the sweeper's full waiting time.
  if (type === 'participant_left' && reason === 'CLIENT_INITIATED') {
    return left(pool, room, userId, at);
  }
}

/** Receive LiveKit's messages. LiveKit has no member token; its signature is the proof. */
export function webhookRoute(app: FastifyInstance, pool: Pool, liveKit: LiveKit): void {
  app.register(async scope => {
    // The signature covers the exact bytes, so the body must not be parsed first.
    scope.removeAllContentTypeParsers();

    scope.addContentTypeParser(
      'application/webhook+json',
      { parseAs: 'buffer' },
      (_request, body, done) => {
        done(null, body);
      },
    );

    scope.post(webhookPath, { bodyLimit: 65_536 }, async (request, reply) => {
      const event = Buffer.isBuffer(request.body)
        ? await liveKit.readWebhook(request.body, request.headers.authorization)
        : undefined;

      if (!event) return fail(401, 'INVALID_SIGNATURE');

      // A failure becomes 503, and LiveKit sends the message again.
      await applyRoomEvent(pool, liveKit, event);

      return reply.code(204).send();
    });
  });
}
