import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { readBalances } from './settlements.js';
import { ExpenseError } from './errors.js';
import { assertEnabled, lockLedger, queueExpenseEvent } from './repository.js';
import type { PolicyContext } from './policies.js';
import { normalizedId } from './split.js';
export type ParentPaymentRequest = {
    id: string;
    groupId: string;
    childId: string;
    parentId: string;
    toUserId: string;
    amountMinor: string;
    currency: string;
    status: 'pending' | 'approved' | 'declined';
    settlementId?: string;
    createdAt: string;
    decidedAt?: string;
};
type Row = {
    id: string;
    group_id: string;
    child_id: string;
    parent_id: string;
    to_user_id: string;
    amount_minor: string;
    currency: string;
    status: ParentPaymentRequest['status'];
    settlement_id: string | null;
    created_at: Date;
    decided_at: Date | null;
};
const columns = 'id,group_id,child_id,parent_id,to_user_id,amount_minor,currency,status,settlement_id,created_at,decided_at';
function view(row: Row): ParentPaymentRequest {
    return { id: row.id, groupId: row.group_id, childId: row.child_id, parentId: row.parent_id,
        toUserId: row.to_user_id, amountMinor: row.amount_minor, currency: row.currency,
        status: row.status, ...(row.settlement_id ? { settlementId: row.settlement_id } : {}),
        createdAt: row.created_at.toISOString(), ...(row.decided_at ? { decidedAt: row.decided_at.toISOString() } : {}) };
}
/** The exact pair debt comes from the same balance suggestion users see in Expenses. */
async function suggestedDebt(client: pg.PoolClient, groupId: string, currency: string, from: string, to: string, context?: PolicyContext) {
    const balances = await readBalances(client, groupId, currency, context);
    return balances.suggestedPayments.find(item => item.fromUserId === from && item.toUserId === to)?.amountMinor ?? '0';
}
/** Validate body fields without accepting extra properties or floating point amounts. */
export function parseParentRequest(value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new ExpenseError(400, 'INVALID_PARENT_PAYMENT_REQUEST');
    const body = value as Record<string, unknown>;
    if (Object.keys(body).length !== 3 || typeof body.parentId !== 'string' || typeof body.toUserId !== 'string' ||
        typeof body.amountMinor !== 'string' || !/^[1-9][0-9]{0,17}$/.test(body.amountMinor) || /[^0-9]/.test(body.amountMinor))
        throw new ExpenseError(400, 'INVALID_PARENT_PAYMENT_REQUEST');
    return { parentId: normalizedId(body.parentId), toUserId: normalizedId(body.toUserId), amountMinor: body.amountMinor };
}
/** Save a request only while the current suggested debt covers it. */
export async function createParentRequest(pool: pg.Pool, args: {
    groupId: string;
    childId: string;
    parentId: string;
    toUserId: string;
    amountMinor: string;
    currency: string;
    key: string;
    activeParentIds: string[];
    policyContext?: PolicyContext;
}) {
    const client = await pool.connect();
    const fingerprint = createHash('sha256').update(JSON.stringify([args.parentId, args.toUserId, args.amountMinor])).digest('hex');
    try {
        await client.query('BEGIN');
        await assertEnabled(client, args.policyContext);
        await lockLedger(client, args.groupId, args.currency);
        const { rows: [old] } = await client.query<Row & {
            fingerprint: string;
        }>(`SELECT ${columns},fingerprint FROM expense_parent_payment_requests WHERE group_id=$1 AND child_id=$2 AND idempotency_key=$3 FOR UPDATE`, [args.groupId, args.childId, args.key]);
        if (old) {
            if (old.fingerprint !== fingerprint)
                throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
            await client.query('COMMIT');
            return view(old);
        }
        const debt = BigInt(await suggestedDebt(client, args.groupId, args.currency, args.childId, args.toUserId, args.policyContext));
        const { rows: reserved } = await client.query<{
            amount_minor: string;
        }>(`SELECT amount_minor FROM expense_settlements WHERE group_id=$1 AND from_user_id=$2 AND to_user_id=$3 AND status='pending'
       UNION ALL SELECT amount_minor FROM expense_parent_payment_requests WHERE group_id=$1 AND child_id=$2 AND to_user_id=$3 AND status='pending' AND parent_id=ANY($4::uuid[])`, [args.groupId, args.childId, args.toUserId, args.activeParentIds]);
        const held = reserved.reduce((sum, row) => sum + BigInt(row.amount_minor), 0n);
        if (BigInt(args.amountMinor) + held > debt)
            throw new ExpenseError(409, 'PAYMENT_EXCEEDS_SUGGESTED_DEBT');
        const { rows: [row] } = await client.query<Row>(`INSERT INTO expense_parent_payment_requests
      (id,group_id,currency,child_id,parent_id,to_user_id,amount_minor,idempotency_key,fingerprint)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${columns}`, [randomUUID(), args.groupId, args.currency, args.childId, args.parentId, args.toUserId, args.amountMinor, args.key, fingerprint]);
        await client.query('COMMIT');
        return view(row);
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
/** Bounded request history, without expense details or idempotency secrets. */
export async function listParentRequests(pool: pg.Pool, where: {
    parentId?: string;
    childId?: string;
    groupId?: string;
    cursor?: string;
    limit?: number;
}) {
    if (!where.parentId && !(where.childId && where.groupId))
        throw new ExpenseError(400, 'INVALID_REQUEST');
    const clauses: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [column, value] of [['parent_id', where.parentId], ['child_id', where.childId], ['group_id', where.groupId]] as const)
        if (value) {
            values.push(value);
            clauses.push(`${column}=$${values.length}`);
        }
    let position: {
        id: string;
        createdAt: string;
    } | undefined;
    if (where.cursor !== undefined) {
        try {
            if (!where.cursor || where.cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(where.cursor))
                throw Error();
            const decoded = JSON.parse(Buffer.from(where.cursor, 'base64url').toString('utf8'));
            if (decoded.kind !== 'parent-payment-requests' || decoded.scope !== JSON.stringify([where.parentId ?? null, where.childId ?? null, where.groupId ?? null]) ||
                normalizedId(decoded.id) !== decoded.id || typeof decoded.createdAt !== 'string' || new Date(decoded.createdAt).toISOString() !== decoded.createdAt)
                throw Error();
            position = decoded;
        }
        catch {
            throw new ExpenseError(400, 'INVALID_CURSOR');
        }
    }
    values.push(position?.createdAt ?? null, position?.id ?? null, Math.min(Math.max(where.limit ?? 25, 1), 100) + 1);
    const { rows } = await pool.query<Row>(`SELECT ${columns} FROM expense_parent_payment_requests WHERE ${clauses.join(' AND ')}
    AND ($${values.length - 2}::timestamptz IS NULL OR (created_at,id)<($${values.length - 2}::timestamptz,$${values.length - 1}::uuid))
    ORDER BY created_at DESC,id DESC LIMIT $${values.length}`, values);
    const limit = Math.min(Math.max(where.limit ?? 25, 1), 100);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? Buffer.from(JSON.stringify({ kind: 'parent-payment-requests', scope: JSON.stringify([where.parentId ?? null, where.childId ?? null, where.groupId ?? null]), id: last.id, createdAt: last.created_at.toISOString() })).toString('base64url') : undefined;
    return { items: page.map(view), ...(nextCursor ? { nextCursor } : {}) };
}
/** A parent decision resolves by both request id and target parent, never by inbox page position. */
export async function getParentRequest(pool: pg.Pool, id: string, parentId: string) {
    const { rows: [row] } = await pool.query<Row>(`SELECT ${columns} FROM expense_parent_payment_requests WHERE id=$1 AND parent_id=$2`, [id, parentId]);
    return row ? view(row) : undefined;
}
/** Serialize parent decisions with the ledger lock; approval records a pending ordinary settlement. */
export async function decideParentRequest(pool: pg.Pool, args: {
    id: string;
    parentId: string;
    decision: 'approve' | 'decline';
    key: string;
    requestId: string;
    activeParentIds: string[];
    policyContext?: PolicyContext;
}) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [found] } = await client.query<Row>(`SELECT ${columns} FROM expense_parent_payment_requests WHERE id=$1`, [args.id]);
        if (!found || found.parent_id !== args.parentId)
            throw new ExpenseError(404, 'PARENT_PAYMENT_REQUEST_NOT_FOUND');
        await assertEnabled(client, args.policyContext);
        await lockLedger(client, found.group_id, found.currency);
        const { rows: [row] } = await client.query<Row>(`SELECT ${columns} FROM expense_parent_payment_requests WHERE id=$1 FOR UPDATE`, [args.id]);
        const { rows: [receipt] } = await client.query<{
            decision: string;
        }>(`SELECT decision FROM expense_parent_decision_receipts WHERE request_id=$1 AND parent_id=$2 AND idempotency_key=$3`, [args.id, args.parentId, args.key]);
        if (receipt && receipt.decision !== args.decision)
            throw new ExpenseError(409, 'IDEMPOTENCY_CONFLICT');
        if (row.status !== 'pending') {
            if (receipt && row.status === (args.decision === 'approve' ? 'approved' : 'declined')) {
                await client.query('COMMIT');
                return view(row);
            }
            throw new ExpenseError(409, 'PARENT_PAYMENT_REQUEST_DECIDED');
        }
        if (!receipt)
            await client.query('INSERT INTO expense_parent_decision_receipts(request_id,parent_id,idempotency_key,decision) VALUES($1,$2,$3,$4)', [args.id, args.parentId, args.key, args.decision]);
        let settlementId: string | null = null;
        if (args.decision === 'approve') {
            const debt = BigInt(await suggestedDebt(client, row.group_id, row.currency, row.child_id, row.to_user_id, args.policyContext));
            const { rows: heldRows } = await client.query<{
                amount_minor: string;
            }>(`SELECT amount_minor FROM expense_settlements WHERE group_id=$1 AND from_user_id=$2 AND to_user_id=$3 AND status='pending'
         UNION ALL SELECT amount_minor FROM expense_parent_payment_requests WHERE group_id=$1 AND child_id=$2 AND to_user_id=$3 AND status='pending' AND id<>$4 AND parent_id=ANY($5::uuid[])`, [row.group_id, row.child_id, row.to_user_id, row.id, args.activeParentIds]);
            const held = heldRows.reduce((sum, item) => sum + BigInt(item.amount_minor), 0n);
            if (BigInt(row.amount_minor) + held > debt)
                throw new ExpenseError(409, 'PAYMENT_EXCEEDS_SUGGESTED_DEBT');
            settlementId = randomUUID();
            const paymentKey = `parent-request:${row.id}`;
            const fingerprint = createHash('sha256').update(JSON.stringify({ toUserId: row.to_user_id, amountMinor: row.amount_minor })).digest('hex');
            await client.query(`INSERT INTO expense_settlements(id,group_id,currency,from_user_id,to_user_id,amount_minor,idempotency_key,fingerprint) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [settlementId, row.group_id, row.currency, row.child_id, row.to_user_id, row.amount_minor, paymentKey, fingerprint]);
            // The person being paid must confirm, so their screen has to show it.
            await queueExpenseEvent(client, 'settlement.created', row.group_id, { settlementId, actorId: args.parentId });
        }
        const status = args.decision === 'approve' ? 'approved' : 'declined';
        const { rows: [updated] } = await client.query<Row>(`UPDATE expense_parent_payment_requests SET status=$2,settlement_id=$3,decided_at=clock_timestamp() WHERE id=$1 RETURNING ${columns}`, [row.id, status, settlementId]);
        await client.query('COMMIT');
        return view(updated);
    }
    catch (error) {
        await client.query('ROLLBACK');
        throw error;
    }
    finally {
        client.release();
    }
}
