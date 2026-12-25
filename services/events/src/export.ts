import type { Pool } from 'pg';

/** One event created by the member. */
export interface ExportedEvent {
  id: string;
  circleId: string;
  title: string;
  startsAt: string;
  timeZone: string;
  place: string;
  createdAt: string;
}

/** One event RSVP submitted by the member. */
export interface ExportedReply {
  eventId: string;
  eventTitle: string;
  choice: string;
  updatedAt: string;
}

/** One poll created by the member. */
export interface ExportedPoll {
  id: string;
  circleId: string;
  question: string;
  closesAt: string;
  createdAt: string;
}

/** One poll vote cast by the member. */
export interface ExportedVote {
  question: string;
  choice: string;
  updatedAt: string;
}

/** Everything Events stores about one signed-in member for download. */
export interface EventsExport {
  eventsCreated: ExportedEvent[];
  replies: ExportedReply[];
  pollsCreated: ExportedPoll[];
  votes: ExportedVote[];
}

/** Read one member's created events, RSVPs, created polls and poll votes. */
export async function memberExport(db: Pool, userId: string): Promise<EventsExport> {
  const eventsResult = await db.query<{
    id: string;
    circleId: string;
    title: string;
    startsAt: Date;
    timeZone: string;
    place: string;
    createdAt: Date;
  }>(
    `SELECT
      id,
      group_id AS "circleId",
      title,
      starts_at AS "startsAt",
      time_zone AS "timeZone",
      place,
      created_at AS "createdAt"
    FROM events
    WHERE organizer_id = $1
    ORDER BY created_at DESC, id DESC`,
    [userId],
  );

  const repliesResult = await db.query<{
    eventId: string;
    eventTitle: string;
    choice: string;
    updatedAt: Date;
  }>(
    `SELECT
      r.event_id AS "eventId",
      e.title AS "eventTitle",
      r.choice,
      r.updated_at AS "updatedAt"
    FROM event_rsvps r
    JOIN events e ON e.id = r.event_id
    WHERE r.user_id = $1
    ORDER BY r.updated_at DESC, r.event_id DESC`,
    [userId],
  );

  const pollsResult = await db.query<{
    id: string;
    circleId: string;
    question: string;
    closesAt: Date;
    createdAt: Date;
  }>(
    `SELECT
      id,
      group_id AS "circleId",
      question,
      closes_at AS "closesAt",
      created_at AS "createdAt"
    FROM group_polls
    WHERE creator_id = $1
    ORDER BY created_at DESC, id DESC`,
    [userId],
  );

  const votesResult = await db.query<{
    question: string;
    choice: string;
    updatedAt: Date;
  }>(
    `SELECT
      p.question,
      o.label AS choice,
      v.updated_at AS "updatedAt"
    FROM group_poll_votes v
    JOIN group_polls p ON p.id = v.poll_id
    JOIN group_poll_options o ON o.poll_id = v.poll_id AND o.id = v.option_id
    WHERE v.user_id = $1
    ORDER BY v.updated_at DESC, v.poll_id DESC`,
    [userId],
  );

  return {
    eventsCreated: eventsResult.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      title: row.title,
      startsAt: row.startsAt.toISOString(),
      timeZone: row.timeZone,
      place: row.place,
      createdAt: row.createdAt.toISOString(),
    })),
    replies: repliesResult.rows.map(row => ({
      eventId: row.eventId,
      eventTitle: row.eventTitle,
      choice: row.choice,
      updatedAt: row.updatedAt.toISOString(),
    })),
    pollsCreated: pollsResult.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      question: row.question,
      closesAt: row.closesAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
    })),
    votes: votesResult.rows.map(row => ({
      question: row.question,
      choice: row.choice,
      updatedAt: row.updatedAt.toISOString(),
    })),
  };
}
