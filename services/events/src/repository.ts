import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { eventsEnabled } from './policies.js';

/** The fields a member supplies when creating an event. */
export type EventInput = {
  title: string;
  startsAt: string;
  timeZone: string;
  place: string;
  reminderMinutes?: number[];
  sourcePollId?: string;
};

/** Every field of the edit form, plus the version of the event it was filled from. */
export type EventUpdate = {
  title: string;
  startsAt: string;
  timeZone: string;
  place: string;
  reminderMinutes: number[];
  version: number;
};

/** The signed-in member and the circle role that Groups just reported. */
export type EventActor = { userId: string; role: string };

/** Only the organizer or a circle owner may edit or cancel an event. */
export function canManageEvent(organizerId: string, actor: EventActor): boolean {
  return actor.role === 'owner' || organizerId === actor.userId;
}

/** An event as the API returns it, with RSVP totals. */
export type Event = {
  id: string;
  organizerId: string;
  details: EventInput;
  version: number;
  cancelledAt?: string;
  rsvpCounts: { yes: number; no: number; maybe: number };
};

/** The same event as the database returns it, in snake_case. */
type EventRow = {
  id: string;
  organizer_id: string;
  title: string;
  starts_at: string;
  time_zone: string;
  place: string;
  reminder_minutes: number[];
  source_poll_id: string | null;
  version: number;
  cancelled_at: Date | null;
  yes_count: number | string;
  no_count: number | string;
  maybe_count: number | string;
};

// A page cursor is "<start time>|<event id>" of the last item seen.
const cursorPattern =
  /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3,6}Z)\|([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

/** Reject impossible dates such as 30 February, which Date would silently roll over. */
function validCursorTime(value: string): boolean {
  const parsed = new Date(value);

  return parsed.getUTCFullYear() >= 1 && parsed.toISOString() === value.slice(0, 23) + 'Z';
}

// Date handles offsets but only retains milliseconds. Preserve the fractional tail.
/** Normalise a timestamp to UTC text without losing microseconds. */
function utcStart(value: string) {
  const fraction = /\.(\d+)/.exec(value)?.[1] ?? '';

  return new Date(value).toISOString().slice(0, 23) + fraction.slice(3).replace(/0+$/, '') + 'Z';
}

/** PostgreSQL stores six fractional digits and would round, so drop the rest here. */
function storedStart(utc: string) {
  return utc.slice(0, -1).slice(0, 26) + 'Z';
}

/** Convert a database row into the API shape. */
function encodeEvent(row: EventRow): Event {
  const startsAt = utcStart(row.starts_at);

  return {
    id: row.id,
    organizerId: row.organizer_id,
    details: {
      title: row.title,
      startsAt,
      timeZone: row.time_zone,
      place: row.place,
      reminderMinutes: row.reminder_minutes,
      ...(row.source_poll_id ? { sourcePollId: row.source_poll_id } : {}),
    },
    version: row.version,
    ...(row.cancelled_at ? { cancelledAt: row.cancelled_at.toISOString() } : {}),
    rsvpCounts: {
      yes: Number(row.yes_count),
      no: Number(row.no_count),
      maybe: Number(row.maybe_count),
    },
  };
}

// Shared SELECT: the event plus its yes/no/maybe counts.
const selection = `SELECT e.id, e.organizer_id, e.title,
  to_char(e.starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS starts_at,
  e.time_zone, e.place,
  e.reminder_minutes, e.source_poll_id, e.version, e.cancelled_at,
  count(r.user_id) FILTER (WHERE r.choice = 'yes')::int AS yes_count,
  count(r.user_id) FILTER (WHERE r.choice = 'no')::int AS no_count,
  count(r.user_id) FILTER (WHERE r.choice = 'maybe')::int AS maybe_count
  FROM events e LEFT JOIN event_rsvps r ON r.event_id = e.id`;

/** Compare reminder choices by value: order and repeats make no difference to members. */
function offsets(minutes: number[]) {
  return [...new Set(minutes)].sort((a, b) => a - b).join();
}

/** Save one row per reminder offset. An offset that still has a sent row is not added again. */
async function saveReminders(client: PoolClient, eventId: string) {
  await client.query(
    `INSERT INTO event_reminder_schedule(event_id,reminder_minutes,group_id,due_at)
     SELECT e.id,reminder.minutes,e.group_id,e.starts_at - reminder.minutes * interval '1 minute'
     FROM events e CROSS JOIN unnest(e.reminder_minutes) AS reminder(minutes)
     WHERE e.id=$1 ON CONFLICT (event_id,reminder_minutes) DO NOTHING`,
    [eventId],
  );
}

type NoticeType = 'event.announce_requested' | 'event.updated' | 'event.cancelled';

/** Queue one message for Notifications. It carries ids only, never the event's title or place. */
async function queueNotice(
  client: PoolClient,
  type: NoticeType,
  groupId: string,
  eventId: string,
  userId: string,
) {
  const id = randomUUID();

  const payload = {
    id,
    type,
    version: 1,
    source: 'events',
    occurredAt: new Date().toISOString(),
    subject: userId,
    requestId: randomUUID(),
    data: { groupId, eventId, occurrenceId: randomUUID() },
  };

  await client.query(
    'INSERT INTO event_announce_outbox(id,payload,created_at) VALUES($1,$2,statement_timestamp())',
    [id, payload],
  );
}

/** Tell open screens to reload. Separate from notices: no message is sent and nothing is rate limited. */
async function queueScreenChange(
  client: PoolClient,
  groupId: string,
  eventId: string,
  action: 'created' | 'updated' | 'cancelled' | 'rsvp',
) {
  const id = randomUUID();

  await client.query('INSERT INTO event_event_outbox(id,payload) VALUES($1,$2)', [
    id,
    {
      id,
      type: 'event.changed',
      version: 1,
      source: 'events',
      occurredAt: new Date().toISOString(),
      subject: eventId,
      requestId: randomUUID(),
      data: { groupId: groupId.toLowerCase(), eventId, action },
    },
  ]);
}

/** Whether this event already queued an edit notice in the last minute. */
async function recentlyNotified(client: PoolClient, groupId: string, eventId: string) {
  // The same lock as announcements, so notices for one circle are counted one at a time.
  await client.query('SELECT pg_advisory_xact_lock(59,hashtext($1))', [groupId.toLowerCase()]);

  const recent = await client.query<{ found: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM event_announce_outbox
       WHERE payload->>'type'='event.updated'
         AND payload->'data'->>'eventId'=$1
         AND created_at > statement_timestamp()-interval '1 minute'
     ) AS found`,
    [eventId.toLowerCase()],
  );

  return recent.rows[0].found;
}

/** All SQL for events and RSVPs. */
export class EventRepository {
  constructor(private readonly pool: Pool) {}

  /** Read only identities and choices; an event from another circle must not reveal its attendees. */
  async rsvps(groupId: string, eventId: string) {
    await this.get(groupId, eventId);
    const { rows } = await this.pool.query<{ userId: string; choice: 'yes' | 'no' | 'maybe' }>(
      `SELECT r.user_id AS "userId",r.choice
       FROM event_rsvps r JOIN events e ON e.id=r.event_id
       WHERE e.group_id=$1 AND e.id=$2 ORDER BY r.user_id`,
      [groupId, eventId],
    );

    return rows;
  }

  /** Create an event once per idempotency key; a retry returns the first result. */
  async create(
    groupId: string,
    userId: string,
    key: string,
    input: EventInput,
    // Without a region only the global switch is checked.
    place: { region?: string; organizationId?: string } = {},
  ): Promise<Event> {
    if (!key || key.length > 512) throw new Error('invalid_input');

    const details: EventInput = {
      title: input.title,
      startsAt: utcStart(input.startsAt),
      timeZone: input.timeZone,
      place: input.place,
      reminderMinutes: input.reminderMinutes ?? (input.sourcePollId ? [60] : []),
      ...(input.sourcePollId ? { sourcePollId: input.sourcePollId.toLowerCase() } : {}),
    };

    const requestHash = createHash('sha256')
      .update(JSON.stringify({ groupId, details }))
      .digest('hex');

    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      // Make concurrent retries of the same key wait for each other.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `events:create:${userId}:${key}`,
      ]);

      if (details.sourcePollId) {
        // Serialize different members and keys attempting to create from one poll.
        const poll = await client.query<{ closed_at: string | null; final_result: string | null; winner_option_id: string | null }>(
          'SELECT closed_at,final_result,winner_option_id FROM group_polls WHERE id=$1 AND group_id=$2 FOR UPDATE',
          [details.sourcePollId, groupId],
        );
        if (!poll.rowCount) throw new Error('poll_not_found');
        const result = poll.rows[0];
        if (!result.closed_at || result.final_result !== 'winner' || !result.winner_option_id) {
          throw new Error('poll_winner_required');
        }
      }

      const prior = await client.query<{
        request_hash: string;
        event_id: string;
        group_id: string;
      }>(
        `SELECT request_hash, event_id, group_id FROM event_idempotency
         WHERE organizer_id=$1 AND idempotency_key=$2`,
        [userId, key],
      );

      if (prior.rowCount) {
        if (prior.rows[0].group_id !== groupId || prior.rows[0].request_hash !== requestHash) {
          throw new Error('conflict');
        }

        const result = await client.query<EventRow>(
          `${selection} WHERE e.group_id=$1 AND e.id=$2 GROUP BY e.id`,
          [groupId, prior.rows[0].event_id],
        );

        if (!result.rowCount) throw new Error('not_found');
        await client.query('COMMIT');

        return encodeEvent(result.rows[0]);
      }

      // After the retry check, so an event that was already created is still confirmed.
      if (!(await eventsEnabled(client, place.region ?? '', place.organizationId))) {
        throw new Error('policy_disabled');
      }

      if (details.sourcePollId) {
        const existing = await client.query('SELECT id FROM events WHERE source_poll_id=$1', [details.sourcePollId]);
        if (existing.rowCount) throw new Error('poll_event_exists');
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO events (group_id, organizer_id, title, starts_at, time_zone, place, reminder_minutes, source_poll_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [
          groupId,
          userId,
          details.title,
          storedStart(details.startsAt),
          details.timeZone,
          details.place,
          details.reminderMinutes,
          details.sourcePollId ?? null,
        ],
      );

      await saveReminders(client, inserted.rows[0].id);
      await client.query(
        `INSERT INTO event_idempotency (group_id, organizer_id, idempotency_key, request_hash, event_id)
         VALUES ($1,$2,$3,$4,$5)`,
        [groupId, userId, key, requestHash, inserted.rows[0].id],
      );

      const result = await client.query<EventRow>(
        `${selection} WHERE e.group_id=$1 AND e.id=$2 GROUP BY e.id`,
        [groupId, inserted.rows[0].id],
      );

      await queueScreenChange(client, groupId, inserted.rows[0].id, 'created');
      await client.query('COMMIT');

      return encodeEvent(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** One page of upcoming or past events, using the period's matching cursor direction. */
  async list(
    groupId: string,
    limit: number,
    cursor?: string,
    period: 'upcoming' | 'past' = 'upcoming',
  ): Promise<{ items: Event[]; nextCursor?: string }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid_input');
    if (period !== 'upcoming' && period !== 'past') throw new Error('invalid_input');
    let cursorTime: string | undefined;
    let cursorId: string | undefined;

    if (cursor !== undefined) {
      const match = cursorPattern.exec(cursor);
      if (!match || !validCursorTime(match[1])) throw new Error('invalid_cursor');
      cursorTime = match[1];
      cursorId = match[2];
    }

    const comparison = period === 'upcoming' ? '>' : '<';
    const ordering = period === 'upcoming' ? 'ASC' : 'DESC';
    const result = await this.pool.query<EventRow>(
      `${selection} WHERE e.group_id=$1
         AND ${period === 'upcoming' ? 'e.starts_at >= statement_timestamp()' : 'e.starts_at < statement_timestamp()'}
         AND ($2::timestamptz IS NULL OR (e.starts_at,e.id)${comparison}($2::timestamptz,$3::uuid))
       GROUP BY e.id ORDER BY e.starts_at ${ordering},e.id ${ordering} LIMIT $4`,
      [groupId, cursorTime ?? null, cursorId ?? null, limit + 1],
    );

    const hasMore = result.rows.length > limit;
    const rows = result.rows.slice(0, limit);
    const last = rows.at(-1);

    return {
      items: rows.map(encodeEvent),
      ...(hasMore && last ? { nextCursor: `${utcStart(last.starts_at)}|${last.id}` } : {}),
    };
  }

  /** One event; the group id in the query stops reading another group's event. */
  async get(groupId: string, eventId: string): Promise<Event> {
    const result = await this.pool.query<EventRow>(
      `${selection} WHERE e.group_id=$1 AND e.id=$2 GROUP BY e.id`,
      [groupId, eventId],
    );

    if (!result.rowCount) throw new Error('not_found');

    return encodeEvent(result.rows[0]);
  }

  /** Replace an event's details, if the caller still has its latest version. */
  async update(
    groupId: string,
    eventId: string,
    actor: EventActor,
    key: string,
    input: EventUpdate,
    place: { region?: string; organizationId?: string } = {},
  ): Promise<Event> {
    const startsAt = storedStart(utcStart(input.startsAt));

    const request = {
      action: 'update',
      title: input.title,
      startsAt,
      timeZone: input.timeZone,
      place: input.place,
      reminderMinutes: input.reminderMinutes,
      version: input.version,
    };

    return this.change(groupId, eventId, actor, key, request, async (client, current) => {
      if (current.cancelledAt) throw new Error('event_cancelled');

      if (!(await eventsEnabled(client, place.region ?? '', place.organizationId))) {
        throw new Error('policy_disabled');
      }

      if (current.version !== input.version) throw new Error('version_conflict');

      const old = current.details;
      const timeChanged = utcStart(startsAt) !== old.startsAt;
      const remindersChanged =
        offsets(input.reminderMinutes) !== offsets(old.reminderMinutes ?? []);

      const changed =
        timeChanged ||
        remindersChanged ||
        input.title !== old.title ||
        input.timeZone !== old.timeZone ||
        input.place !== old.place;

      // Saving an untouched form must not send everybody a notification.
      if (!changed) return undefined;

      await client.query(
        `UPDATE events SET title=$2,starts_at=$3,time_zone=$4,place=$5,reminder_minutes=$6,
           version=version+1 WHERE id=$1`,
        [eventId, input.title, startsAt, input.timeZone, input.place, input.reminderMinutes],
      );

      if (timeChanged || remindersChanged) {
        await client.query(
          'DELETE FROM event_reminder_schedule WHERE event_id=$1 AND transferred_at IS NULL',
          [eventId],
        );

        if (timeChanged) {
          // A sent reminder was about the old time, so a postponed event needs a new one. If its
          // new moment has already passed, as after a five-minute shift, members just had it.
          await client.query(
            `DELETE FROM event_reminder_schedule s USING events e
             WHERE e.id=$1 AND s.event_id=e.id AND s.transferred_at IS NOT NULL
               AND e.starts_at - s.reminder_minutes * interval '1 minute' > statement_timestamp()`,
            [eventId],
          );
        }

        await saveReminders(client, eventId);
      }

      return (await recentlyNotified(client, groupId, eventId)) ? undefined : 'event.updated';
    });
  }

  /** Call an event off. Cancelling it a second time changes nothing and notifies nobody. */
  async cancel(groupId: string, eventId: string, actor: EventActor, key: string): Promise<Event> {
    return this.change(groupId, eventId, actor, key, { action: 'cancel' }, async (client, current) => {
      if (current.cancelledAt) return undefined;

      await client.query(
        `UPDATE events SET cancelled_at=statement_timestamp(),cancelled_by=$2,version=version+1
         WHERE id=$1`,
        [eventId, actor.userId],
      );

      await client.query(
        'DELETE FROM event_reminder_schedule WHERE event_id=$1 AND transferred_at IS NULL',
        [eventId],
      );

      return 'event.cancelled';
    });
  }

  /**
   * Run one edit or cancellation in a transaction: permission, retry check, the change itself,
   * then its receipt and notice. `apply` returns the notice to send, or undefined for none.
   */
  private async change(
    groupId: string,
    eventId: string,
    actor: EventActor,
    key: string,
    request: object,
    apply: (client: PoolClient, current: Event) => Promise<NoticeType | undefined>,
  ): Promise<Event> {
    groupId = groupId.toLowerCase();
    eventId = eventId.toLowerCase();

    const requestHash = createHash('sha256')
      .update(JSON.stringify({ groupId, eventId, request }))
      .digest('hex');

    const client = await this.pool.connect();

    const read = async () => {
      const result = await client.query<EventRow>(
        `${selection} WHERE e.group_id=$1 AND e.id=$2 GROUP BY e.id`,
        [groupId, eventId],
      );

      return encodeEvent(result.rows[0]);
    };

    try {
      await client.query('BEGIN');

      // Make concurrent retries of the same key wait for each other.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `events:change:${actor.userId}:${key}`,
      ]);

      // Locking the event makes competing edits, answers and the reminder worker take turns.
      const event = await client.query<{ organizer_id: string }>(
        'SELECT organizer_id FROM events WHERE group_id=$1 AND id=$2 FOR UPDATE',
        [groupId, eventId],
      );

      if (!event.rowCount) throw new Error('not_found');
      if (!canManageEvent(event.rows[0].organizer_id, actor)) throw new Error('not_event_manager');

      const prior = await client.query<{ request_hash: string }>(
        `SELECT request_hash FROM event_change_idempotency
         WHERE caller_id=$1 AND idempotency_key=$2`,
        [actor.userId, key],
      );

      if (prior.rowCount && prior.rows[0].request_hash !== requestHash) throw new Error('conflict');

      // A retry skips the checks in apply: its change is already saved, so confirm it.
      if (!prior.rowCount) {
        const before = await read();
        const notice = await apply(client, before);

        if ((await read()).version !== before.version) {
          await queueScreenChange(client, groupId, eventId, 'action' in request && request.action === 'cancel' ? 'cancelled' : 'updated');
        }

        await client.query(
          `INSERT INTO event_change_idempotency(caller_id,idempotency_key,request_hash,event_id)
           VALUES($1,$2,$3,$4)`,
          [actor.userId, key, requestHash, eventId],
        );

        if (notice) await queueNotice(client, notice, groupId, eventId, actor.userId);
      }

      const result = await read();
      await client.query('COMMIT');

      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** Save or change the caller's answer and return the fresh counts. */
  async rsvp(
    groupId: string,
    eventId: string,
    userId: string,
    choice: 'yes' | 'no' | 'maybe',
  ): Promise<Event> {
    if (!['yes', 'no', 'maybe'].includes(choice)) throw new Error('invalid_input');
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');

      // Lock the event row so concurrent answers give consistent counts.
      const event = await client.query<{ cancelled_at: Date | null }>(
        'SELECT cancelled_at FROM events WHERE group_id=$1 AND id=$2 FOR UPDATE',
        [groupId, eventId],
      );

      if (!event.rowCount) throw new Error('not_found');
      if (event.rows[0].cancelled_at) throw new Error('event_cancelled');

      const saved = await client.query(
        `INSERT INTO event_rsvps (event_id,user_id,choice) VALUES ($1,$2,$3)
         ON CONFLICT (event_id,user_id) DO UPDATE SET choice=EXCLUDED.choice,updated_at=now()
         WHERE event_rsvps.choice<>EXCLUDED.choice`,
        [eventId, userId, choice],
      );

      // Repeating the same answer changes nothing on anyone's screen.
      if (saved.rowCount) await queueScreenChange(client, groupId, eventId, 'rsvp');

      const result = await client.query<EventRow>(
        `${selection} WHERE e.group_id=$1 AND e.id=$2 GROUP BY e.id`,
        [groupId, eventId],
      );

      await client.query('COMMIT');

      return encodeEvent(result.rows[0]);
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async announce(
    groupId: string, eventId: string, userId: string, key: string, region: string, organizationId?: string,
  ): Promise<{ action: 'notify' }> {
    groupId = groupId.toLowerCase();
    eventId = eventId.toLowerCase();
    const requestHash = createHash('sha256').update(JSON.stringify({ action: 'notify', groupId, eventId })).digest('hex');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize reuse of one caller's key even if competing requests name
      // different groups. Take this lock before the separate group lock.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',
        [`events:announce:${userId}:${key}`]);
      if (!(await eventsEnabled(client, region, organizationId))) throw new Error('policy_disabled');
      const prior = await client.query<{ request_hash: string; response: { action: 'notify' } }>(
        'SELECT request_hash,response FROM event_announce_idempotency WHERE caller_id=$1 AND idempotency_key=$2', [userId, key],
      );
      if (prior.rowCount) {
        if (prior.rows[0].request_hash !== requestHash) throw new Error('conflict');
        await client.query('COMMIT');
        return prior.rows[0].response;
      }
      const event = await client.query<{ cancelled_at: Date | null }>(
        'SELECT cancelled_at FROM events WHERE group_id=$1 AND id=$2 FOR SHARE',
        [groupId, eventId],
      );
      if (!event.rowCount) throw new Error('not_found');
      if (event.rows[0].cancelled_at) throw new Error('event_cancelled');
      // All instances share this transaction lock. Count committed requests
      // in a new statement after the wait, using the database's current time.
      await client.query('SELECT pg_advisory_xact_lock(59,hashtext($1))', [groupId]);
      const throttled = await client.query<{ limited: boolean }>(
        `SELECT count(*) >= 5 AS limited FROM event_announce_outbox
         WHERE payload->>'type'='event.announce_requested'
           AND payload->'data'->>'groupId'=$1
           AND created_at > statement_timestamp()-interval '1 minute'`, [groupId],
      );
      if (throttled.rows[0].limited) throw new Error('rate_limited');
      const response = { action: 'notify' as const };
      await client.query(
        'INSERT INTO event_announce_idempotency(caller_id,idempotency_key,request_hash,response) VALUES($1,$2,$3,$4)',
        [userId, key, requestHash, response],
      );
      await queueNotice(client, 'event.announce_requested', groupId, eventId, userId);
      await client.query('COMMIT');
      return response;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }
}
