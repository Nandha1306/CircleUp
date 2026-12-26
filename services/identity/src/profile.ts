import { IdentityError } from './registration/errors.js';

/** The profile a member can see; date of birth is never included. */
export interface MemberProfile {
  id: string;
  email: string;
  displayName: string;
  region: string;
  dateOfBirthLocked: true;
  teacher: boolean;
}

/** Storage used by the profile service. */
export interface ProfileRepository {
  find(accountId: string): Promise<MemberProfile | undefined>;
  rename(accountId: string, displayName: string): Promise<MemberProfile | undefined>;
}

/** Accept only the account ID established by live session authentication. */
export class ProfileService {
  constructor(private readonly repository: ProfileRepository) {}

  /** Treat a missing account as an invalid session. */
  private requireAccount(profile: MemberProfile | undefined): MemberProfile {
    if (!profile) {
      throw new IdentityError(401, 'INVALID_SESSION', 'Account is unavailable');
    }

    return profile;
  }

  /** Return the caller's profile. */
  async read(accountId: string): Promise<MemberProfile> {
    return this.requireAccount(await this.repository.find(accountId));
  }

  /** Change the display name after validating it. */
  async rename(accountId: string, displayName: string): Promise<MemberProfile> {
    const name = displayName.trim();

    if (!name || displayName.length > 80) {
      throw new IdentityError(
        400,
        'INVALID_REQUEST',
        'Provide a display name of 1 to 80 characters',
      );
    }

    return this.requireAccount(await this.repository.rename(accountId, name));
  }
}
