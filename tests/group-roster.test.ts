import { expect, it } from 'vitest';
import { rosterEmails } from '../packages/groups-ui/roster.js';

it('normalizes a pasted email roster and preserves recipient order', () => {
  expect(rosterEmails(' Ana@Example.org, bob@example.org;\ncat@example.org '))
    .toEqual(['ana@example.org', 'bob@example.org', 'cat@example.org']);
});

it('rejects duplicate identities after normalization', () => {
  expect(() => rosterEmails('ana@example.org,ANA@example.org')).toThrow(/duplicate/);
});

it.each(['', '  ', 'name,email\nAna,ana@example.org', 'a@@example.org', '+12025550101'])(
  'rejects invalid or unsupported roster input %s',
  value => expect(() => rosterEmails(value)).toThrow(),
);

it('bounds the number and raw size of recipients', () => {
  expect(() => rosterEmails(Array.from({ length: 101 }, (_, i) => 'a' + i + '@example.org').join(','))).toThrow();
  expect(() => rosterEmails('a'.repeat(30001))).toThrow();
});
