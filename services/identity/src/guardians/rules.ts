import { checkRegistrationAge } from '../registration-age-policy.js';

// Under this age an approved parent is required.
export const ADULT_AGE = 18;

/** Facts that decide whether an account may use the app; the birth date never leaves Identity. */
export interface GuardianFacts {
  dateOfBirth: string;
  hasGuardian: boolean;
}

/** Say whether a person is 18 or older on the given instant's UTC date. */
export function isAdult(dateOfBirth: string, now: number): boolean {
  return checkRegistrationAge(dateOfBirth, new Date(now).toISOString().slice(0, 10), {
    registrationAgeMin: ADULT_AGE,
    registrationAgeMax: Number.MAX_SAFE_INTEGER,
  }).eligible;
}

/** A teen without an approved parent waits. Nothing is stored, so turning 18 needs no update. */
export function waitsForParent(facts: GuardianFacts, now: number): boolean {
  return !facts.hasGuardian && !isAdult(facts.dateOfBirth, now);
}
