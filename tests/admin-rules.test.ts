import { expect, it } from 'vitest';
import { changed } from '../apps/admin/features/policies/Rules';

it('publishes a service only when its draft differs from the loaded version', () => {
  const saved = { scope: { type: 'global' }, version: 'v1', values: { enabled: true, max: 8 } };

  expect(changed({})).toBe(false);
  expect(changed({ saved, values: { enabled: true, max: 8 } })).toBe(false);
  expect(changed({ saved, values: { enabled: false, max: 8 } })).toBe(true);
});
