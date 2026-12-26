import type { FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../packages/member-auth/requests.js', () => ({
  memberMode: () => true,
  memberFor: () => ({
    userId: '00000000-0000-4000-8000-000000000001',
    email: 'Ana@Example.org',
  }),
  adminFor: () => undefined,
  // Required by policies.ts, which actions.ts imports at module load time.
  requirePolicyAdmin: () => undefined,
}));

import { actor } from '../services/groups/src/actions.js';

describe('actor', () => {
  it('returns the signed-in member email in lower case', () => {
    expect(actor({ headers: {} } as FastifyRequest)).toEqual({
      id: '00000000-0000-4000-8000-000000000001',
      email: 'ana@example.org',
      phone: undefined,
      age: undefined,
      admin: false,
    });
  });
});
