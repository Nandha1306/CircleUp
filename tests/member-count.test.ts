import { expect, it } from 'vitest';
import { memberCount, memberWord } from '../packages/groups-ui/member-count';

it('says member for one person and members otherwise', () => {
  expect([0, 1, 2].map(memberCount)).toEqual(['0 members', '1 member', '2 members']);
  expect(memberWord(1)).toBe('member');
});
