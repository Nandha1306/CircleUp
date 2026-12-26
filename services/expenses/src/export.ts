import type { Pool } from 'pg';

/** One expense involving the member, without other people's user ids. */
export interface ExportedExpense {
  id: string;
  circleId: string;
  description: string;
  total: string;
  currency: string;
  createdAt: string;
  deletedAt: string | null;
  paidByMe: boolean;
  createdByMe: boolean;
  myShare: string | null;
}

/** One repayment sent or received by the member, without the other person's user id. */
export interface ExportedRepayment {
  id: string;
  circleId: string;
  currency: string;
  amount: string;
  direction: 'paid' | 'received';
  status: string;
  createdAt: string;
  confirmedAt: string | null;
}

/** One parent request involving the member, with the other party's identity removed. */
export interface ExportedParentPaymentRequest {
  id: string;
  circleId: string;
  currency: string;
  amount: string;
  direction: 'sent' | 'received';
  status: 'pending' | 'approved' | 'declined';
  createdAt: string;
  decidedAt: string | null;
}

/** Everything Expenses stores about one signed-in member for download. */
export interface ExpensesExport {
  expenses: ExportedExpense[];
  repayments: ExportedRepayment[];
  paymentReminders: {
    id: string;
    circleId: string;
    direction: 'sent' | 'received';
    createdAt: string;
    nextAllowedAt: string;
  }[];
  parentPaymentRequests: ExportedParentPaymentRequest[];
}

/** Read one member's expenses and repayments with bigint money kept as strings. */
export async function memberExport(db: Pool, userId: string): Promise<ExpensesExport> {
  const expensesResult = await db.query<{
    id: string;
    circleId: string;
    description: string;
    total: string;
    currency: string;
    createdAt: Date;
    deletedAt: Date | null;
    paidByMe: boolean;
    createdByMe: boolean;
    myShare: string | null;
  }>(
    `SELECT
      e.id,
      e.group_id AS "circleId",
      e.description,
      e.total_minor AS total,
      e.currency,
      e.created_at AS "createdAt",
      e.deleted_at AS "deletedAt",
      (e.payer_id = $1) AS "paidByMe",
      (e.actor_id = $1) AS "createdByMe",
      s.amount_minor AS "myShare"
    FROM expenses e
    LEFT JOIN expense_shares s
      ON s.expense_id = e.id AND s.user_id = $1
    WHERE e.actor_id = $1 OR e.payer_id = $1 OR s.user_id = $1
    ORDER BY e.created_at DESC, e.id DESC`,
    [userId],
  );

  const repaymentsResult = await db.query<{
    id: string;
    circleId: string;
    currency: string;
    amount: string;
    direction: 'paid' | 'received';
    status: string;
    createdAt: Date;
    confirmedAt: Date | null;
  }>(
    `SELECT
      id,
      group_id AS "circleId",
      currency,
      amount_minor AS amount,
      CASE WHEN from_user_id = $1 THEN 'paid' ELSE 'received' END AS direction,
      status,
      created_at AS "createdAt",
      confirmed_at AS "confirmedAt"
    FROM expense_settlements
    WHERE from_user_id = $1 OR to_user_id = $1
    ORDER BY created_at DESC, id DESC`,
    [userId],
  );

  const reminders = await db.query<{
    id: string; circleId: string; direction: 'sent' | 'received';
    createdAt: Date; nextAllowedAt: Date;
  }>(
    `SELECT id,group_id AS "circleId",
       CASE WHEN sender_id=$1 THEN 'sent' ELSE 'received' END AS direction,
       created_at AS "createdAt",next_allowed_at AS "nextAllowedAt"
     FROM expense_payment_reminders WHERE sender_id=$1 OR recipient_id=$1
     ORDER BY created_at DESC,id DESC`, [userId],
  );

  const parentRequestsResult = await db.query<{
    id: string;
    circleId: string;
    currency: string;
    amount: string;
    direction: 'sent' | 'received';
    status: ExportedParentPaymentRequest['status'];
    createdAt: Date;
    decidedAt: Date | null;
  }>(
    `SELECT id,group_id AS "circleId",currency,amount_minor AS amount,
      CASE WHEN child_id=$1 THEN 'sent' ELSE 'received' END AS direction,
      status,created_at AS "createdAt",decided_at AS "decidedAt"
     FROM expense_parent_payment_requests
     WHERE child_id=$1 OR parent_id=$1
     ORDER BY created_at DESC,id DESC`,
    [userId],
  );

  return {
    paymentReminders: reminders.rows.map(row => ({
      id: row.id, circleId: row.circleId, direction: row.direction,
      createdAt: row.createdAt.toISOString(), nextAllowedAt: row.nextAllowedAt.toISOString(),
    })),
    expenses: expensesResult.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      description: row.description,
      total: row.total,
      currency: row.currency,
      createdAt: row.createdAt.toISOString(),
      deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      paidByMe: row.paidByMe,
      createdByMe: row.createdByMe,
      myShare: row.myShare,
    })),
    repayments: repaymentsResult.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      currency: row.currency,
      amount: row.amount,
      direction: row.direction,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      confirmedAt: row.confirmedAt ? row.confirmedAt.toISOString() : null,
    })),
    parentPaymentRequests: parentRequestsResult.rows.map(row => ({
      id: row.id,
      circleId: row.circleId,
      currency: row.currency,
      amount: row.amount,
      direction: row.direction,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    })),
  };
}
