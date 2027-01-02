/** Who is signed in, as read from the access token. */
export interface MemberIdentity {
  userId: string;
  sessionId: string;
  email: string;
  expiresAt: number;
}

/** How the owning screen configures a member session. */
export interface SessionOptions {
  origin: string;
  platform: 'web' | 'mobile';
  /** Keep a caller's authenticated transport for the lifetime of its session. */
  fetch?: typeof fetch;
  changed(): void;
  /** Told when `reconnecting` changes. Separate from changed(), which means the login changed. */
  connection?(): void;
}

/** The signed-in member's own profile. */
export interface MemberProfile {
  id: string;
  email: string;
  displayName: string;
  region: string;
  dateOfBirthLocked: true;
  teacher: boolean;
}

/** Public labels are decoded for presentation only; every API independently verifies the credential. */
export function readMemberIdentity(token: string): MemberIdentity {
  const value = JSON.parse(
    decodeURIComponent(
      Array.from(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')))
        .map(char => '%' + char.charCodeAt(0).toString(16).padStart(2, '0'))
        .join(''),
    ),
  );

  if (
    typeof value.sub !== 'string' ||
    typeof value.sid !== 'string' ||
    typeof value.email !== 'string' ||
    typeof value.exp !== 'number'
  ) {
    throw new Error('Invalid login response');
  }

  return { userId: value.sub, sessionId: value.sid, email: value.email, expiresAt: value.exp * 1000 };
}

/** A failure that says nothing about whether the login is still good: network, timeout or server trouble. */
function transient(error: unknown): boolean {
  const { status = 0, name } = error as { status?: number; name?: string };

  return status === 408 || status === 429 || status >= 500 || name === 'TypeError' || name === 'AbortError';
}

/** Keep access/refresh state in memory and serialize refresh so concurrent API calls cannot replay it. */
export class MemberSession {
  identity?: MemberIdentity;
  waitingIdentity?: MemberIdentity;

  /** Why the app signed the member out, shown on the sign-in form. */
  endedNotice?: string;

  /** True while a saved login is being restored again after a network or server failure. */
  reconnecting = false;

  private cancelRetry = () => {};

  /** Changes when a login is accepted or disposed, so late answers can be recognised. */
  get sessionEpoch(): number {
    return this.generation;
  }

  /** True while a teen is signed in but no parent has approved them yet. */
  get waitingForParent(): boolean {
    return Boolean(this.waitingIdentity);
  }

  private token?: string;
  private refreshToken?: string;
  private refreshing?: Promise<string>;
  private generation = 0;
  private readonly beforeLogout = new Set<() => Promise<void>>();

  /** Receive the owning screen's transport policy and render callback. */
  constructor(private readonly options: SessionOptions) {}

  /** Use Identity's existing web-cookie/mobile-body transport; no credential appears in a URL. */
  private async call(
    path: string,
    body?: object,
    method = 'POST',
    token?: string,
    signal?: AbortSignal,
    keepalive = false,
  ) {
    const controller = new AbortController();

    /** Abort this request when the caller cancels or time runs out. */
    const cancel = () => controller.abort();

    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(cancel, 8000);

    try {
      const send = this.options.fetch ?? fetch;
      const response = await send(this.options.origin + '/v1/auth/' + path, {
        method,
        signal: controller.signal,
        keepalive,
        credentials: this.options.platform === 'web' ? 'include' : 'omit',
        headers: {
          'X-CircleUp-Client': this.options.platform,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });

      if (!response.ok) {
        const problem = await response.json().catch(() => undefined);
        const erasing = response.status === 409 && problem?.code === 'ACCOUNT_BEING_ERASED';
        // Only known public codes affect the registration form; never display a server error body.
        const code = ['PROFILE_REQUIRED', 'INVALID_DATE_OF_BIRTH', 'INVALID_OTP', 'RESEND_COOLDOWN'].includes(problem?.code)
          ? problem.code as string : undefined;

        const error = Object.assign(
          new Error(
            erasing
              ? 'This account is being deleted. You can register again when it is finished.'
              : code === 'INVALID_OTP'
                ? 'That code is invalid or expired. Check it or request a new code.'
                : code === 'INVALID_DATE_OF_BIRTH'
                  ? 'Enter a valid date of birth.'
              : response.status === 429
                ? 'Wait before requesting another code.'
                : 'Identity request denied or unavailable.',
          ),
          { status: response.status, code },
        );

        throw error;
      }

      return response.status === 204 ? undefined : await response.json();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }

  /** Request delivery through the configured mailbox; the UI never reads an internal OTP inbox. */
  async request(email: string): Promise<void> {
    await this.call('otp/request', { email });
  }

  /** Reuse the current login and reject responses that arrive after logout/account replacement. */
  async profile(displayName?: string, signal?: AbortSignal): Promise<MemberProfile> {
    const epoch = this.generation;
    const token = await this.access(signal);

    if (epoch !== this.generation) throw new Error('Session changed');

    const result = await this.call(
      'profile',
      displayName === undefined ? undefined : { displayName },
      displayName === undefined ? 'GET' : 'PATCH',
      this.options.platform === 'mobile' ? token : undefined,
      signal,
    );

    if (epoch !== this.generation) throw new Error('Session changed');

    return result;
  }

  /** Commit returned credentials only if this login attempt was not disposed in the meantime. */
  async verify(
    email: string,
    code: string,
    profile?: { displayName: string; dateOfBirth: string; region: string; consentVersion: string },
  ): Promise<void> {
    const signedOut = !this.identity && !this.waitingIdentity;

    // A saved login still being restored must never land on top of the person signing in now.
    if (signedOut) {
      this.cancelRetry();
      this.setReconnecting(false);
      this.generation++;
    }

    const epoch = this.generation;
    const send = () => this.call('otp/verify', { email, code, ...(profile ? { profile } : {}) });

    // Wait for a restore already in flight, so its cookie cannot overwrite this login's cookie.
    const locks = signedOut && this.options.platform === 'web' ? globalThis.navigator?.locks : undefined;
    const result = locks ? await locks.request('circleup-session-refresh', send) : await send();

    if (epoch !== this.generation) return;

    // A verified replacement must not inherit an older in-flight token rotation.
    this.generation++;
    this.refreshing = undefined;
    this.accept(result);
  }

  /** Reopen the login saved in the browser's secure cookie, so a page refresh does not sign the member out. */
  async restore(attempt = 0): Promise<void> {
    if (this.options.platform !== 'web' || this.identity || this.waitingIdentity) return;

    const epoch = this.generation;

    try {
      const result = await this.rotate();
      if (epoch === this.generation) this.accept(result);
    } catch (error) {
      if (epoch !== this.generation) return;

      // A refusal means nobody is signed in here. A network failure does not, so ask again.
      if (transient(error)) this.scheduleRestore(attempt);
      else this.setReconnecting(false);
    }
  }

  /** Retry after 1, 2, 5 and then every 15 seconds, or as soon as the browser is back online. */
  private scheduleRestore(attempt: number): void {
    this.cancelRetry();

    const again = () => {
      this.cancelRetry();
      void this.restore(attempt + 1);
    };
    const timer = setTimeout(again, [1000, 2000, 5000][attempt] ?? 15_000);

    globalThis.addEventListener?.('online', again);

    this.cancelRetry = () => {
      clearTimeout(timer);
      globalThis.removeEventListener?.('online', again);
    };

    this.setReconnecting(true);
  }

  private setReconnecting(value: boolean): void {
    if (this.reconnecting === value) return;

    this.reconnecting = value;
    this.options.connection?.();
  }

  /** Exchange the refresh credential for a new pair. */
  private async rotate(): Promise<{ accessToken: string; refreshToken?: string }> {
    if (this.options.platform === 'mobile') {
      return this.call('session/refresh', { refreshToken: this.refreshToken });
    }

    // keepalive lets the browser store the new cookie even if the page is refreshed again right now.
    const send = () => this.call('session/refresh', undefined, 'POST', undefined, undefined, true);

    // Tabs share one cookie, and the server ends the login if a cookie is used twice. Take turns.
    const locks = globalThis.navigator?.locks;

    return locks ? await locks.request('circleup-session-refresh', send) : send();
  }

  /** Keep UI identity derived from the same credential; it grants no admin authority. */
  private accept(result: {
    accessToken: string;
    refreshToken?: string;
    accountState?: 'ACTIVE' | 'WAITING_FOR_PARENT';
  }): string {
    if (
      result.accountState !== undefined &&
      result.accountState !== 'ACTIVE' &&
      result.accountState !== 'WAITING_FOR_PARENT'
    ) {
      throw new Error('Invalid login response');
    }

    const identity = readMemberIdentity(result.accessToken);

    this.cancelRetry();
    this.reconnecting = false;
    this.endedNotice = undefined;
    this.identity = result.accountState === 'WAITING_FOR_PARENT' ? undefined : identity;
    this.waitingIdentity = result.accountState === 'WAITING_FOR_PARENT' ? identity : undefined;
    this.token = result.accessToken;
    this.refreshToken = result.refreshToken ?? this.refreshToken;
    this.options.changed();

    return result.accessToken;
  }

  /** One shared rotation promise serves concurrent callers; callers may cancel their own fetch afterward. */
  async access(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error('Request cancelled');
    const epoch = this.generation;

    if (!this.identity && !this.waitingIdentity) {
      throw Object.assign(new Error('Sign in first'), { status: 401 });
    }

    if (!this.identity) {
      throw Object.assign(new Error('Parent approval is required.'), {
        status: 403,
        code: 'PARENT_APPROVAL_REQUIRED',
      });
    }

    const token = await this.credential(signal);

    if (epoch !== this.generation) throw new Error('Session changed');

    if (!this.identity || this.waitingIdentity) {
      throw Object.assign(new Error('Parent approval is required.'), {
        status: 403,
        code: 'PARENT_APPROVAL_REQUIRED',
      });
    }

    return token;
  }

  /** Waiting credentials are restricted to parent-link APIs, logout and refresh. */
  async guardianAccess(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error('Request cancelled');

    if (!this.identity && !this.waitingIdentity) {
      throw Object.assign(new Error('Sign in first'), { status: 401 });
    }

    return this.credential(signal);
  }

  /** A usable access token: the current one, or a new one if it expires within 30 seconds. */
  private async credential(signal?: AbortSignal, force = false): Promise<string> {
    if (signal?.aborted) throw new Error('Request cancelled');
    if (!this.token) throw Object.assign(new Error('Sign in first'), { status: 401 });
    const currentIdentity = this.identity ?? this.waitingIdentity;

    if (!force && currentIdentity && currentIdentity.expiresAt > Date.now() + 30_000) return this.token;

    if (!this.refreshing) {
      const epoch = this.generation;
      const userId = currentIdentity?.userId;

      if (!userId) throw Object.assign(new Error('Sign in first'), { status: 401 });

      this.refreshing = this.rotate()
        .then(result => {
          if (epoch !== this.generation) throw new Error('Session changed');
          // Another tab may have signed in as someone else and replaced the shared cookie.
          if (readMemberIdentity(result.accessToken).userId !== userId) throw new Error('Session changed');
          return this.accept(result);
        })
        .catch(error => {
          // Keep the login through an outage; only a real answer from Identity ends it.
          if (epoch === this.generation && !transient(error)) this.dispose();
          throw error;
        })
        .finally(() => {
          if (epoch === this.generation) this.refreshing = undefined;
        });
    }

    return this.refreshing;
  }

  /** Rotate now after the parent-link overview reports ACTIVE, even if the token is fresh. */
  async refresh(signal?: AbortSignal): Promise<void> {
    await this.credential(signal, true);
  }

  /** Register authenticated client cleanup that must finish before this login is revoked. */
  onBeforeLogout(cleanup: () => Promise<void>): () => void {
    this.beforeLogout.add(cleanup);
    return () => {
      this.beforeLogout.delete(cleanup);
    };
  }

  /** Revoke the server login and clear memory even when the network cannot confirm the logout. */
  async logout(): Promise<void> {
    const epoch = this.generation;
    const startingIdentity = this.identity ?? this.waitingIdentity;
    const userId = startingIdentity?.userId;
    const sessionId = startingIdentity?.sessionId;
    const isStartingSession = () => {
      const current = this.identity ?? this.waitingIdentity;

      return (
        this.generation === epoch &&
        current?.userId === userId &&
        current?.sessionId === sessionId
      );
    };

    try {
      await Promise.allSettled(
        [...this.beforeLogout].map(cleanup => Promise.resolve().then(cleanup)),
      );

      if (!isStartingSession()) return;

      let token: string;

      try {
        token = await this.guardianAccess();
      } catch (error) {
        if (!isStartingSession()) return;
        throw error;
      }

      if (!isStartingSession()) return;

      await this.call(
        'session',
        undefined,
        'DELETE',
        this.options.platform === 'mobile' ? token : undefined,
      );
    } finally {
      if (isStartingSession()) this.dispose();
    }
  }

  /** Forget a login that the server already revoked, and say why on the sign-in form. */
  endWithNotice(notice: string): void {
    this.endedNotice = notice;
    this.dispose();
  }

  /** Account disposal invalidates pending callbacks; native persistence belongs to the owning auth feature. */
  dispose(notify = true): void {
    this.cancelRetry();
    this.reconnecting = false;
    this.generation++;
    this.beforeLogout.clear();
    this.token = this.refreshToken = undefined;
    this.refreshing = undefined;
    this.identity = undefined;
    this.waitingIdentity = undefined;
    if (notify) this.options.changed();
  }
}

/** Feature clients need credential access and display identity, not another login owner. */
export type MemberSessionAccess = Pick<MemberSession, 'identity' | 'access'> &
  Partial<Pick<MemberSession, 'onBeforeLogout'>>;
