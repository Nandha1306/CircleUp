import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { totalsView, type Totals } from '../../../packages/member-auth/totals.js';

const REPORTS_PER_DAY = 20;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const targets = ['group', 'user', 'photo', 'call', 'message'];

/** A refusal with its public code. */
export class AdminError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** What a member reports. */
export interface ReportTarget {
  targetType: string;
  targetId: string;
  reason: string;
}

/** A report as the API returns it; it never says who sent it. */
export interface Report {
  id: string;
  target: ReportTarget;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt: string;
}

/** One admin decision. */
export interface AuditEntry {
  id: string;
  actorId: string;
  action: string;
  resourceId: string;
  occurredAt: string;
  reason?: string;
}

/** One page of a list, newest first. */
export interface Page<T> {
  items: T[];
  nextCursor?: string;
}

interface ReportRow {
  id: string;
  target_type: string;
  target_id: string;
  reason: string;
  status: Report['status'];
  created_at: Date;
  request_hash: string;
}

/** Accept a body only when it has exactly these fields. */
export function fields(value: unknown, names: string[]): Record<string, unknown> {
  const body = value as Record<string, unknown> | null;

  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    Object.keys(body).length !== names.length ||
    !names.every(name => name in body)
  ) {
    throw new AdminError(400, 'INVALID_REQUEST');
  }

  return body;
}

/** Return trimmed text of 1 to 1000 characters. */
function reasonText(value: unknown): string {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (!reason || reason.length > 1000) throw new AdminError(400, 'INVALID_REASON');

  return reason;
}

/** Check an id before it reaches the database. */
export function idText(value: unknown): string {
  if (typeof value !== 'string' || !uuid.test(value)) throw new AdminError(400, 'INVALID_ID');

  return value.toLowerCase();
}

/** Read the retry key header. */
export function retryKey(value: unknown): string {
  if (typeof value !== 'string' || value.length < 16 || value.length > 512) {
    throw new AdminError(400, 'INVALID_RETRY_KEY');
  }

  return value;
}

/** Copy only public fields; the reporter stays out of every answer. */
function view(row: ReportRow): Report {
  return {
    id: row.id,
    target: { targetType: row.target_type, targetId: row.target_id, reason: row.reason },
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

/** Run work in one transaction. */
export async function transaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();

  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');

    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

/** Ask Groups whether this member could have seen what they report. */
export type CheckReportTarget = (reporterId: string, targetType: string, targetId: string) => Promise<boolean>;

/** Save one report; a retry with the same key returns the first one. */
export function createReport(
  pool: Pool,
  reporterId: string,
  key: string,
  body: unknown,
  targetExists?: CheckReportTarget,
): Promise<Report> {
  const input = fields(body, ['targetType', 'targetId', 'reason']);
  const reason = reasonText(input.reason);
  const targetId = idText(input.targetId);

  if (!targets.includes(input.targetType as string)) throw new AdminError(400, 'INVALID_REQUEST');
  if (input.targetType === 'user' && targetId === reporterId) {
    throw new AdminError(400, 'CANNOT_REPORT_YOURSELF');
  }

  const hash = createHash('sha256')
    .update(JSON.stringify([input.targetType, targetId, reason]))
    .digest('hex');

  return transaction(pool, async db => {
    // One report at a time for each person, so the checks below cannot be raced.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['report:' + reporterId]);

    const {
      rows: [prior],
    } = await db.query<ReportRow>(
      'SELECT * FROM reports WHERE reporter_id=$1 AND idempotency_key=$2',
      [reporterId, key],
    );

    if (prior) {
      if (prior.request_hash !== hash) throw new AdminError(409, 'IDEMPOTENCY_CONFLICT');

      return view(prior);
    }

    // Photo and call reports belong to other services and are not checked here.
    if (targetExists && ['group', 'user', 'message'].includes(input.targetType as string)) {
      if (!(await targetExists(reporterId, input.targetType as string, targetId))) {
        throw new AdminError(404, 'REPORT_TARGET_NOT_FOUND');
      }
    }

    const {
      rows: [state],
    } = await db.query<{ today: number; repeated: boolean }>(
      `SELECT count(*) FILTER (WHERE created_at>now()-interval '1 day')::int AS today,
              coalesce(bool_or(status='open' AND target_type=$2 AND target_id=$3),false) AS repeated
       FROM reports WHERE reporter_id=$1`,
      [reporterId, input.targetType, targetId],
    );

    if (state.repeated) throw new AdminError(409, 'ALREADY_REPORTED');
    if (state.today >= REPORTS_PER_DAY) throw new AdminError(429, 'TOO_MANY_REPORTS');

    const {
      rows: [row],
    } = await db.query<ReportRow>(
      `INSERT INTO reports(reporter_id,target_type,target_id,reason,idempotency_key,request_hash)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [reporterId, input.targetType, targetId, reason, key, hash],
    );

    return view(row);
  });
}

/** Read limit and cursor from the query string. */
function paging(query: unknown): { limit: number; after?: [string, string] } {
  const { limit = '25', cursor, ...rest } = query as Record<string, unknown>;

  if (Object.keys(rest).length || !/^\d{1,3}$/.test(String(limit)) || +String(limit) < 1 || +String(limit) > 100) {
    throw new AdminError(400, 'INVALID_REQUEST');
  }
  if (cursor === undefined) return { limit: Number(limit) };

  const [time, id] = Buffer.from(String(cursor), 'base64url').toString('utf8').split('|');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(time) || !uuid.test(id ?? '')) {
    throw new AdminError(400, 'INVALID_CURSOR');
  }

  return { limit: Number(limit), after: [time, id] };
}

/** Read one page of a table, newest first, with one extra row to see whether more follow. */
async function page<R extends { id: string }, T>(
  pool: Pool,
  table: 'reports' | 'admin_audit',
  query: unknown,
  shape: (row: R) => T,
): Promise<Page<T>> {
  const { limit, after } = paging(query);

  // Microseconds are kept as text, because a JavaScript Date would round them away.
  const { rows } = await pool.query<R & { at: string }>(
    `SELECT *,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
     FROM ${table} WHERE $2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid)
     ORDER BY created_at DESC,id DESC LIMIT $1`,
    [limit + 1, after?.[0] ?? null, after?.[1] ?? null],
  );
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);

  return {
    items: shown.map(shape),
    ...(rows.length > limit && last
      ? { nextCursor: Buffer.from(last.at + '|' + last.id).toString('base64url') }
      : {}),
  };
}

/** List reports for an admin. */
export function listReports(pool: Pool, query: unknown): Promise<Page<Report>> {
  return page<ReportRow, Report>(pool, 'reports', query, view);
}

/** Count open reports. A report has no region, so the number is always for everyone. */
export async function reportTotals(pool: Pool): Promise<Totals> {
  const {
    rows: [counts],
  } = await pool.query<{ open: number }>(
    `SELECT count(*)::int AS open FROM reports WHERE status='open'`,
  );

  return totalsView({ global: true, regions: [] }, counts);
}

/** List admin decisions about reports and changes to the shared lists. */
export function listAudit(pool: Pool, query: unknown): Promise<Page<AuditEntry>> {
  return page<
    { id: string; actor_id: string; action: string; resource_id: string; created_at: Date; reason: string | null },
    AuditEntry
  >(pool, 'admin_audit', query, row => ({
    id: row.id,
    actorId: row.actor_id,
    action: row.action,
    resourceId: row.resource_id,
    occurredAt: row.created_at.toISOString(),
    ...(row.reason ? { reason: row.reason } : {}),
  }));
}

/** Close a report once; the decision and its reason are saved together. */
export function decideReport(
  pool: Pool,
  actorId: string,
  reportId: unknown,
  key: string,
  body: unknown,
): Promise<Report> {
  const id = idText(reportId);
  const input = fields(body, ['decision', 'reason']);
  const reason = reasonText(input.reason);
  const decision = input.decision;

  if (decision !== 'resolved' && decision !== 'dismissed') throw new AdminError(400, 'INVALID_REQUEST');

  return transaction(pool, async db => {
    const {
      rows: [report],
    } = await db.query<ReportRow>('SELECT * FROM reports WHERE id=$1 FOR UPDATE', [id]);

    if (!report) throw new AdminError(404, 'UNKNOWN_REPORT');

    if (report.status !== 'open') {
      const same = await db.query(
        `SELECT 1 FROM report_decisions
         WHERE report_id=$1 AND actor_id=$2 AND idempotency_key=$3 AND decision=$4 AND reason=$5`,
        [id, actorId, key, decision, reason],
      );
      if (!same.rowCount) throw new AdminError(409, 'ALREADY_DECIDED');

      return view(report);
    }

    await db.query('UPDATE reports SET status=$2 WHERE id=$1', [id, decision]);
    await db.query(
      `INSERT INTO report_decisions(report_id,actor_id,decision,reason,idempotency_key)
       VALUES ($1,$2,$3,$4,$5)`,
      [id, actorId, decision, reason, key],
    );

    return view({ ...report, status: decision });
  });
}
