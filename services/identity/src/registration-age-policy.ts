// Calendar-only registration checks. The caller supplies today's date in its agreed policy timezone.
/** The allowed age range. */
export interface RegistrationAgePolicy {
  readonly registrationAgeMin: number;
  readonly registrationAgeMax: number;
}

// These match the OpenAPI examples; they are development defaults, not approved enrollment rules.
export const DEVELOPMENT_REGISTRATION_AGE_POLICY: RegistrationAgePolicy = Object.freeze({
  //// Object.freeze prevents changing the development default at runtime
  registrationAgeMin: 18,
  registrationAgeMax: 90,
});

/** Reject invalid configuration before using it to allow or deny registration. */
export function validateRegistrationAgePolicy(policy: RegistrationAgePolicy): void {
  if (
    !Number.isSafeInteger(policy.registrationAgeMin) ||
    !Number.isSafeInteger(policy.registrationAgeMax) ||
    policy.registrationAgeMin < 1 ||
    policy.registrationAgeMax < policy.registrationAgeMin
  ) {
    throw new Error(
      'Registration ages must be positive whole numbers, with minimum no greater than maximum',
    );
  }
}

/** A date without time or time zone. */
interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

/** Validate date components directly: JavaScript Date would normalize some invalid dates. */
function parseCalendarDate(value: string): CalendarDate | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return undefined;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > daysInMonth[month - 1]) return undefined;

  return { year, month, day };
}

/** Eligible, or why not. */
export type RegistrationAgeDecision =
  | { eligible: true }
  | { eligible: false; reason: 'INVALID_DATE_OF_BIRTH' | 'AGE_OUTSIDE_POLICY' };

/** Return a minimal decision; DOB and calculated age do not need to leave Identity. */
export function checkRegistrationAge(
  dateOfBirth: string,
  asOfDate: string,
  policy: RegistrationAgePolicy,
): RegistrationAgeDecision {
  validateRegistrationAgePolicy(policy);
  const today = parseCalendarDate(asOfDate);
  // A broken server date is a configuration/programming error, not a user-age denial.
  if (!today) throw new Error('asOfDate must be a valid YYYY-MM-DD calendar date');
  const birth = parseCalendarDate(dateOfBirth);

  // Strict YYYY-MM-DD strings sort in calendar order because every component has fixed width.
  if (!birth || dateOfBirth > asOfDate) {
    return { eligible: false, reason: 'INVALID_DATE_OF_BIRTH' };
  }

  // Count completed birthdays, not elapsed milliseconds. Feb 29 advances on March 1 in non-leap years.
  const birthdayPending =
    today.month < birth.month || (today.month === birth.month && today.day < birth.day);

  const age = today.year - birth.year - (birthdayPending ? 1 : 0);

  if (age < policy.registrationAgeMin || age > policy.registrationAgeMax) {
    return { eligible: false, reason: 'AGE_OUTSIDE_POLICY' };
  }

  return { eligible: true };
}
