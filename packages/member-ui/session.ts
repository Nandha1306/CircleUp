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
  waitingIdentity?: MemberIdentity;
  get sessionEpoch(): number { return this.generation; }
  get waitingForParent(): boolean { return Boolean(this.waitingIdentity); }
  private token?: string;
  private refreshToken?: string;
  private refreshing?: Promise<string>;
  private generation = 0;

  /** Receive the owning screen's transport policy and render callback. */
  constructor(private readonly options: SessionOptions) {}

  /** Use Identity's existing web-cookie/mobile-body transport; no credential appears in a URL. */
  private async call(path: string, body?: object, method = 'POST', token?: string, signal?: AbortSignal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(cancel, 8000);
    try {
      const response = await fetch(this.options.origin + '/v1/auth/' + path, {
        method,
        signal: controller.signal,
        credentials: this.options.platform === 'web' ? 'include' : 'omit',
        headers: {
          'X-CircleUp-Client': this.options.platform,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        const error = Object.assign(new Error(response.status === 429 ? 'Wait before requesting another code.' : 'Identity request denied or unavailable.'), { status: response.status });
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
  async verify(email: string, code: string, profile?: { displayName: string; dateOfBirth: string; region: string; consentVersion: string }): Promise<void> {
    const epoch = this.generation;
    const result = await this.call('otp/verify', { email, code, ...(profile ? { profile } : {}) });
    if (epoch !== this.generation) return;
    this.accept(result);
  }

  /** Keep UI identity derived from the same credential; it grants no admin authority. */
  private accept(result: { accessToken: string; refreshToken?: string; accountState?: 'ACTIVE' | 'WAITING_FOR_PARENT' }): string {
    if (result.accountState !== undefined && result.accountState !== 'ACTIVE' && result.accountState !== 'WAITING_FOR_PARENT') {
      throw new Error('Invalid login response');
    }
    const identity = readMemberIdentity(result.accessToken);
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
    if (!this.identity && !this.waitingIdentity) throw Object.assign(new Error('Sign in first'), { status: 401 });
    if (!this.identity) throw Object.assign(new Error('Parent approval is required.'), { status: 403, code: 'PARENT_APPROVAL_REQUIRED' });
    const token = await this.credential(signal);
    if (epoch !== this.generation) throw new Error('Session changed');
    if (!this.identity || this.waitingIdentity) {
      throw Object.assign(new Error('Parent approval is required.'), { status: 403, code: 'PARENT_APPROVAL_REQUIRED' });
    }
    return token;
  }

  /** Waiting credentials are restricted to parent-link APIs, logout and refresh. */
  async guardianAccess(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error('Request cancelled');
    if (!this.identity && !this.waitingIdentity) throw Object.assign(new Error('Sign in first'), { status: 401 });
    return this.credential(signal);
  }

  private async credential(signal?: AbortSignal, force = false): Promise<string> {
    if (signal?.aborted) throw new Error('Request cancelled');
    if (!this.token) throw Object.assign(new Error('Sign in first'), { status: 401 });
    const currentIdentity = this.identity ?? this.waitingIdentity;
    if (!force && currentIdentity && currentIdentity.expiresAt > Date.now() + 30_000) return this.token;
    if (!this.refreshing) {
      const epoch = this.generation;
      this.refreshing = this.call('session/refresh', this.options.platform === 'mobile' ? { refreshToken: this.refreshToken } : undefined)
        .then(result => {
          if (epoch !== this.generation) throw new Error('Session changed');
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

  /** Rotate now after the parent-link overview reports ACTIVE, even if the token is fresh. */
  async refresh(signal?: AbortSignal): Promise<void> { await this.credential(signal, true); }

  /** Revoke the server login and clear memory even when the network cannot confirm the logout. */
  async logout(): Promise<void> {
    try {
      const token = await this.guardianAccess();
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
    this.waitingIdentity = undefined;
    if (notify) this.options.changed();
  }
}

/** Feature clients need credential access and display identity, not another login owner. */
export type MemberSessionAccess = Pick<MemberSession, 'identity' | 'access'>;
