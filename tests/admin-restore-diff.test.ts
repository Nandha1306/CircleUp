import { expect, it } from 'vitest';
import { differences } from '../apps/admin/features/policies/Editor';

it('lists only the rules a restore would change', () => {
  expect(differences({ enabled: true, max: 12 }, { enabled: true, max: 10 })).toEqual([['max', 12, 10]]);
  expect(differences({ max: 12 }, { max: 12 })).toEqual([]);
});
