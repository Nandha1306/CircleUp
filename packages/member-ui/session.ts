export interface MemberIdentity {
  userId: string;
  sessionId: string;
  email: string;
  expiresAt: number;
}

export interface SessionOptions {
  origin: string;
  platform: 'web' | 'mobile';
  changed(): void;
}

export interface MemberProfile {
  id: string;
  email: string;
  displayName: string;
  region: string;
  dateOfBirthLocked: true;
}

export interface Guardianship {
  accountState: 'ACTIVE' | 'WAITING_FOR_PARENT';
  guardians: {
    id: string;
    email: string;
    status: 'PENDING' | 'ACTIVE';
    expiresAt?: string;
  }[];
  requests: {
    id: string;
    child: { displayName: string; email: string };
    expiresAt?: string;
  }[];
  children: {
    id: string;
    child: { id: string; displayName: string; email: string };
  }[];
}

/** Public labels are decoded for presentation only; every API independently verifies the credential. */
export function readMemberIdentity(token: string): MemberIdentity {
  const value = JSON.parse(decodeURIComponent(Array.from(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')))
    .map(char => '%' + char.charCodeAt(0).toString(16).padStart(2, '0')).join('')));
  if (typeof value.sub !== 'string' || typeof value.sid !== 'string' || typeof value.email !== 'string' || typeof value.exp !== 'number') {
    throw new Error('Invalid login response');
  }
  return { userId: value.sub, sessionId: value.sid, email: value.email, expiresAt: value.exp * 1000 };
}

/** Keep access/refresh state in memory and serialize refresh so concurrent API calls cannot replay it. */
export class MemberSession {
  identity?: MemberIdentity;
  waiting = false;
  private token?: string;
  private refreshToken?: string;
  private refreshing?: Promise<string>;
  private generation = 0;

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
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(cancel, 8000);
    try {
      const response = await fetch(this.options.origin + '/v1/auth/' + path, {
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
        const error = Object.assign(new Error(response.status === 429
          ? 'Wait before requesting another code.' : 'Identity request denied or unavailable.'), { status: response.status });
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

  /** Reject guardian replies that belong to a login which has since ended. */
  private async authorized<T>(
    path: string,
    body?: object,
    method = 'GET',
  ): Promise<T> {
    const epoch = this.generation;
    const token = await this.access();
    if (epoch !== this.generation) throw new Error('Session changed');

    const result = await this.call(
      path,
      body,
      method,
      this.options.platform === 'mobile' ? token : undefined,
    ) as T;

    if (epoch !== this.generation) throw new Error('Session changed');
    return result;
  }

  guardianship(): Promise<Guardianship> {
    return this.authorized('guardianship');
  }

  askParent(email: string): Promise<unknown> {
    return this.authorized('guardian-links', { email }, 'POST');
  }

  answerChild(id: string, decision: 'accept' | 'decline'): Promise<void> {
    return this.authorized('guardian-links/' + encodeURIComponent(id) + '/decision', {
      decision,
      ...(decision === 'accept' ? { consentVersion: 'v1' } : {}),
    }, 'POST');
  }

  endLink(id: string): Promise<void> {
    return this.authorized('guardian-links/' + encodeURIComponent(id), undefined, 'DELETE');
  }

  /** Open the app once a parent has accepted. */
  async checkApproval(): Promise<boolean> {
    const epoch = this.generation;
    const { accountState } = await this.guardianship();
    if (epoch !== this.generation) throw new Error('Session changed');
    if (accountState !== 'ACTIVE') return false;

    // Status comes first: a failed refresh ends the login. Replace the waiting token only after approval.
    await this.renew();
    return true;
  }

  /** Commit returned credentials only if this login attempt was not disposed in the meantime. */
  async verify(email: string, code: string, profile?: { displayName: string; dateOfBirth: string; region: string; consentVersion: string }): Promise<void> {
    const epoch = this.generation;
    const result = await this.call('otp/verify', { email, code, ...(profile ? { profile } : {}) });
    if (epoch !== this.generation) return;
    this.accept(result);
  }

  /** Reopen the login saved in the browser's secure cookie, so a page refresh does not sign the member out. */
  async restore(): Promise<void> {
    if (this.options.platform !== 'web' || this.identity) return;

    const epoch = this.generation;
    try {
      const result = await this.rotate();
      if (epoch === this.generation) this.accept(result);
    } catch {
      // Nobody is signed in here, or the network failed. The sign-in form is the right answer to both.
    }
  }

  /** Exchange the refresh credential for a new pair. */
  private async rotate(): Promise<{ accessToken: string; refreshToken?: string; accountState?: string }> {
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
  private accept(result: { accessToken: string; refreshToken?: string; accountState?: string }): string {
    this.identity = readMemberIdentity(result.accessToken);
    this.token = result.accessToken;
    this.refreshToken = result.refreshToken ?? this.refreshToken;
    this.waiting = result.accountState === 'WAITING_FOR_PARENT';
    this.options.changed();
    return result.accessToken;
  }

  /** One shared rotation promise serves concurrent callers; callers may cancel their own fetch afterward. */
  async access(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error('Request cancelled');
    if (!this.identity || !this.token) throw Object.assign(new Error('Sign in first'), { status: 401 });
    if (this.identity.expiresAt > Date.now() + 30_000) return this.token;
    return this.renew();
  }

  /** Exchange an expired or waiting credential, sharing rotation with every caller. */
  private async renew(): Promise<string> {
    if (!this.identity || !this.token) throw Object.assign(new Error('Sign in first'), { status: 401 });
    const epoch = this.generation;
    const userId = this.identity.userId;

    if (!this.refreshing) {
      this.refreshing = this.rotate()
        .then(result => {
          if (epoch !== this.generation) throw new Error('Session changed');
          if (readMemberIdentity(result.accessToken).userId !== userId) throw new Error('Session changed');
          return this.accept(result);
        })
        .catch(error => {
          if (epoch === this.generation) this.dispose();
          throw error;
        })
        .finally(() => {
          if (epoch === this.generation) this.refreshing = undefined;
        });
    }
    return this.refreshing;
  }

  /** Revoke the server login and clear memory even when the network cannot confirm the logout. */
  async logout(): Promise<void> {
    try {
      const token = await this.access();
      await this.call('session', undefined, 'DELETE', this.options.platform === 'mobile' ? token : undefined);
    } finally {
      this.dispose();
    }
  }

  /** Account disposal invalidates pending callbacks; native persistence belongs to the owning auth feature. */
  dispose(notify = true): void {
    this.generation++;
    this.token = this.refreshToken = undefined;
    this.refreshing = undefined;
    this.identity = undefined;
    this.waiting = false;
    if (notify) this.options.changed();
  }
}

/** Feature clients need credential access and display identity, not another login owner. */
export type MemberSessionAccess = Pick<MemberSession, 'identity' | 'access'>;
