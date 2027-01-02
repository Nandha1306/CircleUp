import { ApiError, type Group, type MobileApi, type Profile, type Session } from './api';

export interface LoginState {
  screen: 'email' | 'code' | 'waiting' | 'groups';
  email: string;
  busy: boolean;
  error?: string;
  groups: Group[];
  nextCursor?: string;
  resendAt: number;
  signupRequired?: boolean;
  /** Opening a saved sign-in: still trying, or the server could not be reached. */
  restoring?: 'trying' | 'failed';
}

/** Where the phone keeps the refresh token while the app is closed. */
export interface SessionStore {
  load(): Promise<string | null>;
  save(refreshToken: string): Promise<void>;
  clear(): Promise<void>;
}

/** Start every session from the same signed-out state. */
const initial = (): LoginState => ({
  screen: 'email',
  email: '',
  busy: false,
  groups: [],
  resendAt: 0,
});

/** The server refused the sign-in itself. A lost connection or a busy server must not sign anybody out. */
const refused = (error: unknown) =>
  !(error instanceof ApiError) || [400, 401, 403, 404, 409].includes(error.status);

// Keep age eligibility on Identity. The client only checks date shape, calendar
// validity, required consent and basic fields before making a registration call.
export function validateProfile(profile: Profile, now: number): Profile {
  const date = new Date(`${profile.dateOfBirth}T00:00:00Z`);

  if (
    !profile.displayName.trim() ||
    profile.displayName.length > 80 ||
    profile.dateOfBirth.startsWith('0000-') ||
    !/^\d{4}-\d{2}-\d{2}$/.test(profile.dateOfBirth) ||
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== profile.dateOfBirth ||
    date.getTime() > now ||
    !/^[A-Z]{2}$/.test(profile.region) ||
    !profile.consentVersion.trim() ||
    profile.consentVersion.length > 40
  ) {
    throw new ApiError(
      400,
      'INVALID_PROFILE',
      'Enter your name, a valid birth date and a two-letter country code.',
    );
  }

  return { ...profile, displayName: profile.displayName.trim() };
}

// A small observable controller makes session transitions testable without
// mocking native UI. Tokens are private. The access token lives only in memory;
// the refresh token is also kept in the phone's encrypted store, when there is one.
export class LoginController {
  state = initial();
  private listeners = new Set<() => void>();
  private session?: Session;
  private expiresAt = 0;
  private profile?: Profile;
  private recoveryCode?: string;
  private revision = 0;
  private guardianEpoch = 0;
  get sessionEpoch(): number {
    return this.guardianEpoch;
  }

  constructor(
    private api: MobileApi,
    private now = () => Date.now(),
    private store?: SessionStore,
  ) {
    if (store) this.state = { ...initial(), restoring: 'trying' };
  }

  // One change at a time, so a late save can never bring back a sign-in that was removed.
  private stored: Promise<unknown> = Promise.resolve();

  /** Save the newest refresh token, or remove it. A full or broken store only costs a new sign-in. */
  private remember(refreshToken?: string) {
    const store = this.store;
    if (!store) return;

    this.stored = this.stored
      .then(() => refreshToken ? store.save(refreshToken) : store.clear())
      .catch(() => {});
  }

  /** Open the saved sign-in when the app starts, or again after a failed connection. */
  async restore() {
    if (!this.store || this.session || this.state.busy) return;
    const revision = ++this.revision;
    this.patch({ restoring: 'trying', busy: true, error: undefined });

    try {
      const refreshToken = await this.store.load().catch(() => null);
      if (revision !== this.revision) return;

      if (!refreshToken) {
        this.patch({ restoring: undefined, busy: false });
        return;
      }

      const session = await this.api.refresh(refreshToken);
      if (revision !== this.revision) return;

      this.guardianEpoch++;
      this.save(session);
      this.patch({
        restoring: undefined,
        busy: false,
        screen: session.accountState === 'WAITING_FOR_PARENT' ? 'waiting' : 'groups',
      });
      if (this.state.screen === 'groups') await this.loadGroups();
    } catch (error) {
      if (revision !== this.revision) return;

      if (refused(error)) {
        this.remember();
        this.patch({
          restoring: undefined,
          busy: false,
          error: 'Your session expired. Please sign in again.',
        });
      } else this.patch({ restoring: 'failed', busy: false, error: this.message(error) });
    }
  }

  /** Give up on the saved sign-in and show the email step. */
  forgetSavedSession() {
    ++this.revision;
    this.remember();
    this.patch({ restoring: undefined, busy: false, error: undefined });
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  snapshot = () => this.state;

  /** Update part of the state and tell the screen to redraw. */
  private patch(patch: Partial<LoginState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }

  /** Keep the session, and note when its token expires. */
  private save(session: Session) {
    this.session = session;
    this.remember(session.refreshToken);
    this.expiresAt = this.now() + session.expiresIn * 1000;
  }

  /** Block a child account, and clear its open features, until a parent approves it. */
  private requireActive(session: Session) {
    if (session.accountState === 'WAITING_FOR_PARENT' || this.state.screen === 'waiting') {
      if (this.state.screen !== 'waiting') {
        for (const listener of this.sessionClearListeners) {
          try {
            listener();
          } catch {
            /* Clear every protected feature. */
          }
        }
      }

      this.patch({ screen: 'waiting', groups: [], nextCursor: undefined });
      throw new ApiError(
        403,
        'PARENT_APPROVAL_REQUIRED',
        'Your account is waiting for parent approval.',
      );
    }
  }

  private message(error: unknown) {
    return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
  }

  // A lost refresh response might already have consumed the rotating token. The server accepts
  // a short retry, and refuses a later one; only its refusal requires a new sign-in.
  private renewal?: { current: Session; promise: Promise<Session> };

  /** Refresh the session once, even when several requests need it together. */
  private async renew(current: Session) {
    if (!current.refreshToken)
      throw new ApiError(401, 'SESSION_EXPIRED', 'Your session expired. Please sign in again.');
    if (this.renewal?.current === current) return this.renewal.promise;

    const promise = this.api.refresh(current.refreshToken).catch(error => {
      if (!refused(error)) throw error;
      throw new ApiError(
        401,
        'SESSION_EXPIRED',
        'Your session could not be renewed. Please sign in again.',
      );
    });

    this.renewal = { current, promise };

    try {
      return await promise;
    } finally {
      if (this.renewal?.promise === promise) this.renewal = undefined;
    }
  }

  /** Check the email address and ask for a sign-in code. */
  async requestCode(email: string, profile?: Profile) {
    if (this.state.busy) return;
    const normalized = email.trim().toLowerCase();

    if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      this.patch({ error: 'Enter a valid email address.' });
      return;
    }

    try {
      this.profile = profile ? validateProfile(profile, this.now()) : undefined;
    } catch (error) {
      this.patch({ error: this.message(error) });
      return;
    }

    this.recoveryCode = undefined;
    const revision = ++this.revision;
    this.patch({ busy: true, error: undefined });

    try {
      await this.api.requestCode(normalized);
      if (revision !== this.revision) return;

      this.patch({
        screen: 'code',
        email: normalized,
        signupRequired: false,
        resendAt: this.now() + 60_000,
      });
    } catch (error) {
      if (revision === this.revision) this.patch({ error: this.message(error) });
    } finally {
      if (revision === this.revision) this.patch({ busy: false });
    }
  }

  /** Ask for a new code once the waiting time is over. */
  async resend() {
    if (this.state.screen !== 'code' || this.now() < this.state.resendAt) return;
    await this.requestCode(this.state.email, this.profile);
  }

  /** Go back to the email step and ignore any reply still on its way. */
  editEmail() {
    ++this.revision;
    this.profile = undefined;
    this.recoveryCode = undefined;
    this.patch({ screen: 'email', signupRequired: false, busy: false, error: undefined });
  }

  /** Finish sign-up with the new profile and the code already entered. */
  async completeRegistration(profile: Profile) {
    if (this.state.busy || !this.state.signupRequired || !this.recoveryCode) return;

    try {
      this.profile = validateProfile(profile, this.now());
    } catch (error) {
      this.patch({ error: this.message(error) });
      return;
    }

    const code = this.recoveryCode;
    this.recoveryCode = undefined;
    // Identity leaves the verified challenge unconsumed when registration fails.
    this.patch({ screen: 'code', signupRequired: false, error: undefined });
    await this.verify(code);
  }

  /** Check the six-digit code and open the session. */
  async verify(code: string) {
    if (this.state.busy || this.state.screen !== 'code') return;

    if (!/^\d{6}$/.test(code)) {
      this.patch({ error: 'Enter the six-digit code from your email.' });
      return;
    }

    const revision = ++this.revision;
    this.patch({ busy: true, error: undefined });

    try {
      const session = await this.api.verify(this.state.email, code, this.profile);
      if (revision !== this.revision) return;
      this.guardianEpoch++;
      this.save(session);
      this.profile = undefined;
      this.recoveryCode = undefined;

      if (session.accountState === 'WAITING_FOR_PARENT') {
        this.patch({ screen: 'waiting', groups: [], nextCursor: undefined, busy: false });
        return;
      }

      this.patch({ screen: 'groups', groups: [], nextCursor: undefined, busy: false });
      await this.loadGroups();
    } catch (error) {
      if (revision !== this.revision) return;

      if (
        error instanceof ApiError &&
        ((error.status === 400 &&
          ['PROFILE_REQUIRED', 'INVALID_DATE_OF_BIRTH'].includes(error.code)) ||
          (error.status === 403 && error.code === 'AGE_OUTSIDE_POLICY'))
      ) {
        this.recoveryCode = code;
        this.patch({ screen: 'email', signupRequired: true, error: this.message(error) });
      } else {
        this.patch({ error: this.message(error) });
      }
    } finally {
      if (revision === this.revision) this.patch({ busy: false });
    }
  }

  // Retry an authenticated read at most once after refresh. A non-401 error
  // never spends a refresh token. A stale async response cannot restore logout.
  async loadGroups(more = false) {
    if (
      this.state.busy ||
      this.state.screen !== 'groups' ||
      !this.session ||
      (more && !this.state.nextCursor)
    )
      return;
    const revision = ++this.revision;
    const cursor = more ? this.state.nextCursor : undefined;
    this.patch({ busy: true, error: undefined });

    try {
      let current = this.session;
      let refreshed = false;

      if (this.expiring()) {
        current = await this.renew(current);
        if (revision !== this.revision) return;
        this.save(current);
        refreshed = true;
      }

      let page;
      this.requireActive(current);

      try {
        page = await this.api.groups(current.accessToken, cursor);
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          error.status !== 401 ||
          !current.refreshToken ||
          refreshed ||
          revision !== this.revision
        )
          throw error;
        current = await this.renew(current);
        if (revision !== this.revision) return;
        this.save(current);
        this.requireActive(current);
        page = await this.api.groups(current.accessToken, cursor);
      }

      if (revision !== this.revision) return;
      const combined = more ? [...this.state.groups, ...page.items] : page.items;

      this.patch({
        groups: [...new Map(combined.map(group => [group.id, group])).values()],
        nextCursor: page.nextCursor,
      });
    } catch (error) {
      if (revision !== this.revision) return;
      if (error instanceof ApiError && error.status === 401)
        this.clearSession('Your session expired. Please sign in again.');
      else
        this.patch({
          error: this.message(error),
          ...(error instanceof ApiError && error.status === 403
            ? { groups: [], nextCursor: undefined }
            : {}),
        });
    } finally {
      if (revision === this.revision) this.patch({ busy: false });
    }
  }

  private sessionClearListeners = new Set<() => void>();
  private beforeLogoutListeners = new Set<(token?: string) => Promise<void>>();
  private locationRefresh?: Promise<Session>;

  /** Let a feature clean up when the member signs out. */
  onSessionCleared(listener: () => void) {
    this.sessionClearListeners.add(listener);

    return () => {
      this.sessionClearListeners.delete(listener);
    };
  }

  /** Cleanup may use this session token after local UI is cleared, before revocation. */
  onBeforeLogout(listener: (token?: string) => Promise<void>) {
    this.beforeLogoutListeners.add(listener);

    return () => {
      this.beforeLogoutListeners.delete(listener);
    };
  }

  // Only the explicitly consented location task may retain this access token
  // in platform SecureStore, bounded by the share/access expiry. Never expose
  // a refresh token to a headless task.
  async locationCredential(): Promise<{ token: string; expiresAt: number }> {
    const current = this.session;
    const revision = this.revision;
    if (!current) throw new ApiError(401, 'SESSION_EXPIRED', 'Sign in again.');
    this.requireActive(current);

    if (this.expiresAt - this.now() < 305_000) {
      this.locationRefresh ??= this.renew(current).finally(() => {
        this.locationRefresh = undefined;
      });

      let renewed: Session;

      try {
        renewed = await this.locationRefresh;
      } catch (error) {
        if (revision === this.revision && refused(error)) this.clearSession('Sign in again.');
        throw error;
      }

      if (revision !== this.revision || !this.session)
        throw new ApiError(401, 'SESSION_EXPIRED', 'Sign in again.');
      this.save(renewed);
      this.requireActive(renewed);
    }

    return { token: this.session!.accessToken, expiresAt: this.expiresAt };
  }

  // Media receives a current in-memory token, never a persisted/query token.
  // Concurrent thumbnail requests share a rotating-token refresh operation.
  private mediaRefresh?: Promise<Session>;

  /** Renew half a minute early, so that a token cannot expire on its way to the server. */
  private expiring(): boolean {
    return this.now() >= this.expiresAt - 30_000;
  }

  /** Return a valid access token, renewing the session when it has expired. */
  async accessToken(): Promise<string> {
    const current = this.session;
    const revision = this.revision;
    if (!current) throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');
    this.requireActive(current);

    if (this.expiring()) {
      this.mediaRefresh ??= this.renew(current).finally(() => {
        this.mediaRefresh = undefined;
      });

      let renewed: Session;

      try {
        renewed = await this.mediaRefresh;
      } catch (error) {
        if (revision === this.revision && refused(error)) this.clearSession('Please sign in again.');
        throw error;
      }

      if (revision !== this.revision || !this.session)
        throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');
      this.save(renewed);
      this.requireActive(renewed);
    }

    return this.session!.accessToken;
  }

  /** Waiting credentials are usable only by the parent-link Identity client. */
  async guardianAccess(signal?: AbortSignal): Promise<string> {
    const epoch = this.guardianEpoch;
    const current = this.session;
    if (signal?.aborted) throw new ApiError(0, 'CANCELLED', 'Request cancelled.');
    if (!current) throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');

    if (this.expiring()) {
      try {
        const next = await this.renew(current);
        if (epoch !== this.guardianEpoch || !this.session)
          throw new ApiError(401, 'SESSION_EXPIRED', 'Session changed.');
        if (this.session === current) this.save(next);
      } catch (error) {
        if (epoch === this.guardianEpoch && refused(error)) this.clearSession('Please sign in again.');
        throw error;
      }
    }

    if (epoch !== this.guardianEpoch || !this.session)
      throw new ApiError(401, 'SESSION_EXPIRED', 'Session changed.');
    if (signal?.aborted) throw new ApiError(0, 'CANCELLED', 'Request cancelled.');
    return this.session.accessToken;
  }

  /** Parent approval changes token purpose only after Identity rotates the session. */
  async checkParentApproval(signal?: AbortSignal): Promise<void> {
    const epoch = this.guardianEpoch;
    const current = this.session;
    if (signal?.aborted || !current)
      throw new ApiError(401, 'SESSION_EXPIRED', 'Please sign in again.');
    let next: Session;

    try {
      next = await this.renew(current);
    } catch (error) {
      if (epoch === this.guardianEpoch && refused(error))
        this.clearSession('Your session could not be renewed. Please sign in again.');
      throw error;
    }

    if (epoch !== this.guardianEpoch || !this.session)
      throw new ApiError(401, 'SESSION_EXPIRED', 'Session changed.');
    if (this.session === current) this.save(next);
    if (signal?.aborted) return;

    if (this.session.accountState === 'WAITING_FOR_PARENT') {
      this.patch({ screen: 'waiting', groups: [], nextCursor: undefined, busy: false });
      return;
    }

    this.patch({
      screen: 'groups',
      groups: [],
      nextCursor: undefined,
      busy: false,
      error: undefined,
    });

    await this.loadGroups();
  }

  endGuardianSession(): void {
    this.clearSession('Your session has expired. Please sign in again.');
  }

  /** The server revoked every login when deletion was scheduled; explain that on sign-in. */
  endForDeletion(notice: string): void {
    this.clearSession(notice);
  }

  /** Remove everything private from memory and the phone, and return to sign-in. */
  private clearSession(error?: string) {
    this.remember();
    this.guardianEpoch++;
    ++this.revision;

    for (const listener of this.sessionClearListeners) {
      try {
        listener();
      } catch {
        /* Session must still be cleared if native cleanup fails. */
      }
    }

    this.session = undefined;
    this.expiresAt = 0;
    this.profile = undefined;
    this.recoveryCode = undefined;
    this.state = { ...initial(), error };
    this.listeners.forEach(listener => listener());
  }

  /** Sign out on this phone first, then tell the server. */
  async logout() {
    const token = this.session?.accessToken;
    const cleanup = [...this.beforeLogoutListeners].map(listener => {
      try {
        return Promise.resolve(listener(token));
      } catch {
        return Promise.resolve();
      }
    });
    this.clearSession();
    const revision = this.revision;

    // Cleanup uses bounded requests. Sign-out continues even if a feature
    // cannot confirm its native or server-side stop.
    await Promise.allSettled(cleanup);

    try {
      if (token) await this.api.logout(token);
    } catch {
      if (revision === this.revision)
        this.patch({ error: 'Signed out on this device. Server sign-out could not be confirmed.' });
    }
  }
}
