import type { EligibilityAccounts } from './repository.js';
import { checkRegistrationAge } from '../registration-age-policy.js';
import { ADULT_AGE } from '../guardians/rules.js';

/** Groups' question: is this user within these ages today? */
export interface EligibilityRequest {
  userId: string;
  policyVersion: string;
  minimumAge: number;
  maximumAge: number;
  scopeTimeZone: string;
}

/** Distinguish invalid caller input from a database dependency failure. */
export class EligibilityInputError extends Error {}

/** Select year/month/day in the requested zone without relying on the machine's timezone. */
export function policyDate(instant: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));

  const component = (name: string) => parts.find((part) => part.type === name)!.value;

  return `${component('year').padStart(4, '0')}-${component('month')}-${component('day')}`;
}

/** Answers age checks without ever revealing the birth date. */
export class EligibilityService {
  /** Receive the private account lookup and trusted clock; DOB never leaves this service. */
  constructor(
    private readonly accounts: EligibilityAccounts,
    private readonly now: () => number = Date.now,
  ) {}

  /** Where the account is registered; undefined for an unknown id. */
  async region(userId: string): Promise<string | undefined> {
    if (!this.accounts.findRegion) throw new Error('Region lookup unavailable');

    return this.accounts.findRegion(userId);
  }

  /** Apply Groups' policy and echo its version; registration policy is a separate decision. */
  async check(request: EligibilityRequest): Promise<{
    eligible: boolean;
    policyVersion: string;
    parentApprovalRequired: boolean;
  }> {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.userId) ||
      !/^v[1-9][0-9]{0,18}$/.test(request.policyVersion) ||
      !Number.isSafeInteger(request.minimumAge) ||
      !Number.isSafeInteger(request.maximumAge) ||
      request.minimumAge < 1 ||
      request.maximumAge < request.minimumAge ||
      request.maximumAge > 0xffffffff ||
      typeof request.scopeTimeZone !== 'string' ||
      !request.scopeTimeZone ||
      request.scopeTimeZone.length > 100 ||
      /^[+-]/.test(request.scopeTimeZone)
    ) {
      throw new EligibilityInputError('Invalid eligibility request');
    }

    let today: string;

    try {
      today = policyDate(this.now(), request.scopeTimeZone);
    } catch {
      throw new EligibilityInputError('Invalid policy timezone');
    }

    const birthDate = await this.accounts.findBirthDate(request.userId);

    const eligible = birthDate
      ? checkRegistrationAge(birthDate, today, {
          registrationAgeMin: request.minimumAge,
          registrationAgeMax: request.maximumAge,
        }).eligible
      : false;

    // An unknown account is not eligible anyway, so answer the stricter way.
    const adult =
      birthDate !== undefined &&
      checkRegistrationAge(birthDate, today, {
        registrationAgeMin: ADULT_AGE,
        registrationAgeMax: Number.MAX_SAFE_INTEGER,
      }).eligible;

    return { eligible, policyVersion: request.policyVersion, parentApprovalRequired: !adult };
  }
}
