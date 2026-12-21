// Fixed calendar dates make birthday and leap-year behavior reproducible on every machine.
import { describe, expect, it } from 'vitest';
import {
  checkRegistrationAge,
  DEVELOPMENT_REGISTRATION_AGE_POLICY as policy,
  validateRegistrationAgePolicy,
} from '../services/identity/src/registration-age-policy.js';

describe('registration age policy', () => {
  it.each([
    [18, 90], [18, 18], [1, 120],
  ])('accepts an inclusive range %i–%i', (registrationAgeMin, registrationAgeMax) => {
    expect(() => validateRegistrationAgePolicy({ registrationAgeMin, registrationAgeMax })).not.toThrow();
  });

  it.each([
    [0, 90], [-1, 90], [18, 17], [18.5, 90], [18, 90.5],
    [NaN, 90], [18, Infinity], [18, Number.MAX_SAFE_INTEGER + 1],
  ])('rejects invalid configuration %s–%s', (registrationAgeMin, registrationAgeMax) => {
    expect(() => validateRegistrationAgePolicy({ registrationAgeMin, registrationAgeMax })).toThrow();
  });

  it.each([
    ['2008-12-19', false], // Eighteenth birthday is tomorrow.
    ['2008-12-18', true],  // Minimum age starts on the birthday.
    ['2008-12-17', true],
    ['1936-12-18', true],  // Maximum age itself is allowed.
    ['1935-12-19', true],  // Still 90 until tomorrow.
    ['1935-12-18', false], // Turning 91 is outside the range.
  ])('evaluates birthday boundary %s', (birth, eligible) => {
    expect(checkRegistrationAge(birth, '2026-12-18', policy)).toEqual(
      eligible ? { eligible: true } : { eligible: false, reason: 'AGE_OUTSIDE_POLICY' },
    );
  });

  it.each(['2026-12-19', '2000-02-30', '1900-02-29', '0000-01-01', '2000-13-01',
    '2000-01-00', '2000-1-01', '2000-01-01T00:00:00Z', 'not-a-date', ''])('rejects invalid/future DOB %s', (birth) => {
    expect(checkRegistrationAge(birth, '2026-12-18', policy)).toEqual({ eligible: false, reason: 'INVALID_DATE_OF_BIRTH' });
  });

  it('uses March 1 for a February 29 birthday in a non-leap year', () => {
    expect(checkRegistrationAge('2008-02-29', '2026-02-28', policy).eligible).toBe(false);
    expect(checkRegistrationAge('2008-02-29', '2026-03-01', policy).eligible).toBe(true);
    expect(checkRegistrationAge('2000-02-29', '2024-02-29', policy).eligible).toBe(true);
  });

  it('uses the supplied policy instead of hardcoding development ages', () => {
    expect(checkRegistrationAge('2006-12-18', '2026-12-18', { registrationAgeMin: 21, registrationAgeMax: 80 })).toEqual({ eligible: false, reason: 'AGE_OUTSIDE_POLICY' });
  });

  it('reports invalid server dates and policy as errors rather than user denials', () => {
    expect(() => checkRegistrationAge('2000-01-01', '2026-02-30', policy)).toThrow('asOfDate');
    expect(() => checkRegistrationAge('2000-01-01', '2026-12-18', { registrationAgeMin: 90, registrationAgeMax: 18 })).toThrow();
  });
});
