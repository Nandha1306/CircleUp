import { describe, expect, it } from 'vitest';
import { expenseMemberName } from '../packages/expenses-ui/Expenses';
import { markersFor } from '../packages/location-ui/model';
import { memberName } from '../packages/member-ui/names';

const owner = 'aaaa1111-1111-4111-8111-111111111111';
const first = 'a2411111-1111-4111-8111-111111111111';
const second = 'b7772222-2222-4222-8222-222222222222';

describe('member names', () => {
  it('shows the real display name', () => {
    const members = [{ userId: owner, role: 'owner', displayName: 'Nandha' }];

    expect(memberName(members, owner)).toBe('Nandha');
  });

  it('adds a short id when two members share a name', () => {
    const members = [
      { userId: first, role: 'member', displayName: 'Pavi' },
      { userId: second, role: 'member', displayName: 'Pavi' },
    ];

    expect(memberName(members, first)).toBe('Pavi (a241)');
    expect(memberName(members, second)).toBe('Pavi (b777)');
  });

  it('falls back without ever showing a raw id', () => {
    const members = [
      { userId: owner, role: 'owner', displayName: owner },
      { userId: first, role: 'member' },
    ];

    expect(memberName(members, owner)).toBe('Circle owner');
    expect(memberName(members, first)).toBe('Member 2');
    expect(memberName(members, second)).toBe('Member');
  });

  it('keeps "You" for the signed-in member in expenses', () => {
    const members = [
      { userId: owner, role: 'owner', displayName: 'Nandha' },
      { userId: first, role: 'member', displayName: 'Pavi' },
    ];

    expect(expenseMemberName(members, owner, owner)).toBe('You');
    expect(expenseMemberName(members, owner, first)).toBe('Pavi');
  });

  it('labels map markers with names, or the demo label without a member list', () => {
    const data = {
      shares: [{ id: 's', userId: first, endsAt: '2090-01-01T00:00:00Z', latestPoint: { latitude: 0, longitude: 0 } }],
      pins: [],
    };
    const members = [{ userId: first, role: 'member', displayName: 'Pavi' }];

    expect(markersFor(data, 0, id => memberName(members, id))[0].label).toBe('Pavi');
    expect(markersFor(data, 0)[0].label).toBe('User a');
  });

  it('marks names that could be mistaken for someone else', () => {
    const people = [
      { userId: 'aaaa1111', role: 'member', displayName: 'Pavi' },
      { userId: 'bbbb2222', role: 'member', displayName: ' pavi ' },
      { userId: 'cccc3333', role: 'member', displayName: 'You' },
    ];

    expect(memberName(people, 'aaaa1111')).toBe('Pavi (aaaa)');
    expect(memberName(people, 'cccc3333')).toBe('You (cccc)');
  });

  it('keeps past members apart in old expenses', () => {
    expect(expenseMemberName([], 'self', 'dddd4444')).toBe('Past member (dddd)');
  });
});
