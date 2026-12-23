import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { EligibilityInputError, EligibilityService, policyDate } from '../services/identity/src/eligibility/service.js';

describe('private eligibility decisions', () => {
  const request = {
    userId: randomUUID(), policyVersion: 'v2', minimumAge: 18,
    maximumAge: 90, scopeTimeZone: 'UTC',
  };

  it.each([
    ['UTC', '2026-12-19'],
    ['Asia/Kolkata', '2026-12-20'],
    ['America/Los_Angeles', '2026-12-19'],
  ])('uses calendar boundaries for %s', (zone, expected) => {
    expect(policyDate(Date.parse('2026-12-19T20:00:00Z'), zone)).toBe(expected);
  });

  it.each([
    ['2008-12-20', false], ['2008-12-19', true],
    ['1936-12-19', true], ['1935-12-19', false],
  ])('checks inclusive ages for DOB %s and returns no DOB', async (dob, eligible) => {
    const accounts = { findBirthDate: vi.fn().mockResolvedValue(dob) };
    const service = new EligibilityService(accounts, () => Date.parse('2026-12-19T20:00:00Z'));
    expect(await service.check(request)).toEqual({
      eligible, policyVersion: 'v2', parentApprovalRequired: dob === '2008-12-20',
    });
    if (dob === '2008-12-20') {
      expect(await service.check({ ...request, scopeTimeZone: 'Asia/Kolkata' })).toEqual({
        eligible: true, policyVersion: 'v2', parentApprovalRequired: false,
      });
    }
  });

  it('denies a missing account and rejects invalid caller inputs before a database read', async () => {
    const accounts = { findBirthDate: vi.fn().mockResolvedValue(undefined) };
    const service = new EligibilityService(accounts);
    expect(await service.check(request)).toEqual({
      eligible: false, policyVersion: 'v2', parentApprovalRequired: true,
    });
    accounts.findBirthDate.mockClear();
    for (const override of [
      { userId: 'invalid' }, { policyVersion: 'v0' }, { minimumAge: 0 },
      { maximumAge: 1 }, { scopeTimeZone: 'Invalid/Zone' },
    ]) {
      await expect(service.check({ ...request, ...override })).rejects.toBeInstanceOf(EligibilityInputError);
    }
    expect(accounts.findBirthDate).not.toHaveBeenCalled();
  });
});
