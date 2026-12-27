import { getPool } from './db.js';

// Only the trusted stream adapter may call this after validating the v1 envelope.
// A subject is not necessarily the recipient. Resolve addresses privately at send time.
export type Event = { id: string; version: 1 } & (
   { source: 'identity'; type: 'otp.requested'; data: { deliveryId: string } }
  | {
      source: 'groups';
      type: 'invite.created';
      data: { inviteId: string; groupId?: string; channel: 'email' | 'link' | 'phone' };
    }
);

/** Record an event once and queue an email for it unless the user opted out. */
export async function receive(event: Event, memberId?: string) {
  if (event.type === 'invite.created' && event.data.channel !== 'email') return 'ignored';

  const reference =
    event.type === 'otp.requested' ? event.data.deliveryId : event.data.inviteId;

  // A new receipt gates the inbox insert. A failed inbox write rolls both back.
  if (event.type === 'invite.created' && memberId) {
    if (!event.data.groupId) throw Error('Missing invite group');

    const result = await getPool().query(
      `
      WITH policy AS (
        SELECT COALESCE(email_enabled,false) AS email,
          COALESCE($5::uuid=ANY(muted_group_ids),false) AS muted
        FROM (VALUES ($4::uuid)) AS target(id)
        LEFT JOIN notification_preferences ON user_id=target.id
      ), receipt AS (
        INSERT INTO notification_delivery(event_id,kind,reference_id,member_id,group_id,state)
        SELECT $1,$2,$3,$4,$5,CASE WHEN email AND NOT muted THEN 'pending' ELSE 'suppressed' END
        FROM policy ON CONFLICT DO NOTHING RETURNING kind,state
      ), inbox AS (
        INSERT INTO notifications(user_id,kind,title,group_id)
        SELECT $4,kind,'Group invitation',$5 FROM receipt,policy WHERE NOT muted
      )
      SELECT state FROM receipt`,
      [event.id, event.type, reference, memberId, event.data.groupId]
    );

    if (!result.rows.length) return 'duplicate';

    return result.rows[0].state === 'pending' ? 'queued' : 'suppressed';
  }

  const result = await getPool().query(
    'INSERT INTO notification_delivery(event_id,kind,reference_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
    [event.id, event.type, reference]
  );

  return result.rowCount ? 'queued' : 'duplicate';
}

/** One queued delivery. */
export type Job = {
  event_id: string;
  kind: Event['type'];
  reference_id: string;
  attempts: number;
  member_id?: string | null;
  group_id?: string | null;
};

/** The email to send. */
export type Letter = {
  recipient: string;
  subject: string;
  text: string;
  expiresAt: number;
};

/** Build the email just before sending; undefined means it must not be sent any more. */
export type Resolve = (job: Job) => Promise<Letter | undefined>;

/** The email provider interface. */
export type Mailer = { send(key: string, letter: Letter): Promise<void> };

// Retry keys describe the logical message even when the stream event ID changes.
// A provider must honor this key across timeouts and process restarts.
export function providerKey(kind: Job['kind'], reference: string) {
  return 'circleup:' + kind + ':' + reference.toLowerCase();
}

/** Send one job and return its new state. */
export async function deliver(
  job: Job,
  resolve: Resolve,
  mail: Mailer
) {
  try {
    const letter = await resolve(job);

    if (!letter) return 'suppressed';

    if (!Number.isFinite(letter.expiresAt) || letter.expiresAt <= Date.now()) {
      return 'failed';
    }

    // Check again after resolving content. A user can opt out during backoff.
    if (job.kind === 'invite.created' && job.member_id) {
      const allowed = await getPool().query(
        `SELECT 1 FROM notification_preferences
        WHERE user_id=$1 AND email_enabled AND NOT ($2::uuid=ANY(muted_group_ids))`,
        [job.member_id, job.group_id]
      );

      if (!job.group_id || !allowed.rows.length) return 'suppressed';
    }

    await mail.send(providerKey(job.kind, job.reference_id), letter);

    return 'sent';
  } catch (error) {
    // Provider errors can include credentials or message text. Never log or persist them.
    if (
      job.kind === 'otp.requested' && error && typeof error === 'object' &&
      'retryable' in error && error.retryable === false
    ) {
      return 'failed';
    }
    return job.attempts >= 3 ? 'failed' : 'pending';
  }
}

// Claim one due receipt without holding a DB connection during network I/O.
// The attempt number fences late completions after the one-minute lease expires.
export async function processOne(resolve: Resolve, mail: Mailer, kind?: Event['type']) {
  const db = getPool();

  const result = await db.query<Job>(`
    UPDATE notification_delivery SET attempts=attempts+1, available_at=now()+interval '1 minute'
    WHERE event_id=(SELECT event_id FROM notification_delivery
      WHERE state='pending' AND available_at<=now() AND ($1::text IS NULL OR kind=$1)
      ORDER BY available_at,event_id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING event_id,kind,reference_id,attempts,member_id,group_id`, [kind ?? null]);

  const job = result.rows[0];

  if (!job) return 'idle';
  const state = job.attempts > 3 ? 'failed' : await deliver(job, resolve, mail);

  await db.query(
    `UPDATE notification_delivery SET state=$3,
    available_at=now()+interval '5 seconds' * attempts
    WHERE event_id=$1 AND attempts=$2 AND state='pending'`,
    [job.event_id, job.attempts, state]
  );

  return state;
}

// Test-only mailbox. No HTTP endpoint exposes the content.
export function localMailbox() {
  const letters = new Map<string, Letter>();

  /** Throw unless running in tests or local development. */
  function guard() {
    const mode = process.env.NODE_ENV;

    if (
      mode !== 'test' &&
      !(mode === 'development' && process.env.CIRCLEUP_LOCAL === '1')
    ) {
      throw Error('Local only');
    }
  }

  guard();

  return {
    async send(key: string, letter: Letter) {
      guard();
      if (!letters.has(key)) letters.set(key, { ...letter });
    },
    read(recipient: string) {
      guard();

      return [...letters.values()]
        .filter(x => x.recipient === recipient && x.expiresAt > Date.now())
        .map(x => ({ ...x }));
    },
    clear() {
      guard();
      letters.clear();
    },
  };
}
