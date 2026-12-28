import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { adminFor, memberMode } from '../../../packages/member-auth/requests.js';
import {
  totalsScope,
  totalsView,
  type Totals,
  type TotalsScope,
} from '../../../packages/member-auth/totals.js';
import { fail } from './errors.js';

/** Count calls started since 00:00 UTC and calls that are active now. */
export async function callTotals(pool: Pool, scope: TotalsScope): Promise<Totals> {
  // expires_at keeps an overdue call out of "active" even if the sweeper has stopped.
  const {
    rows: [counts],
  } = await pool.query<{ startedToday: number; activeNow: number }>(
    `SELECT
       count(*) FILTER (
         WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
       )::int AS "startedToday",
       count(*) FILTER (WHERE status='active' AND expires_at>now())::int AS "activeNow"
     FROM calls
     WHERE $1::boolean OR upper(region)=ANY($2::text[])`,
    [scope.global, scope.regions],
  );

  return totalsView(scope, counts);
}

/** Return what this admin may count, using the same permission as Calls policy. */
function authorize(request: FastifyRequest): TotalsScope {
  if (memberMode()) {
    return totalsScope(adminFor(request), 'calls') ?? fail(403, 'ADMIN_SCOPE_DENIED');
  }

  // Local fixture mode has one administrator, as in the policy routes.
  if (request.headers.authorization !== 'Bearer local-1') return fail(403, 'ADMIN_SCOPE_DENIED');

  return { global: true, regions: [] };
}

/** Register the numbers shown on the admin dashboard. */
export function callTotalsRoute(app: FastifyInstance, pool: Pool) {
  app.get(
    '/v1/admin/totals/calls',
    {
      // Set before the login check, so a refusal is not stored either.
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      },
    },
    async request => callTotals(pool, authorize(request)),
  );
}
