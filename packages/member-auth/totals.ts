import type { AdminActor, PolicyGrant } from './admin.js';

// A regional number below this could point at a person, so it is never sent.
const SMALLEST_REGIONAL_COUNT = 5;

/** Which rows an admin's numbers may include. */
export interface TotalsScope {
  global: boolean;
  regions: string[];
}

/** An exact number, or only the fact that it is smaller than a limit. */
export type Total = { count: number } | { fewerThan: number };

/** One service's numbers for the admin dashboard; never a name or an id. */
export interface Totals {
  scope: 'global' | 'regions';
  totals: Record<string, Total>;
}

/** Read the global and region grants for one permission; undefined means no access to totals. */
export function totalsScope(
  actor: AdminActor | undefined,
  domain: PolicyGrant['domain'],
): TotalsScope | undefined {
  const grants = actor?.grants.filter(grant => grant.domain === domain) ?? [];
  const global = grants.some(grant => grant.type === 'global');
  const regions = grants.flatMap(grant => (grant.type === 'region' && grant.id ? [grant.id] : []));

  // An organization grant alone does not open totals.
  return global || regions.length ? { global, regions } : undefined;
}

/** Build the answer, replacing small regional numbers with a "fewer than" field. */
export function totalsView(scope: TotalsScope, counts: Record<string, number>): Totals {
  const totals = Object.entries(counts).map(([name, count]): [string, Total] => {
    const hidden = !scope.global && count < SMALLEST_REGIONAL_COUNT;

    return [name, hidden ? { fewerThan: SMALLEST_REGIONAL_COUNT } : { count }];
  });

  return {
    scope: scope.global ? 'global' : 'regions',
    totals: Object.fromEntries(totals),
  };
}
