// Transport types follow docs v2/openapi.json. Tokens stay in the controller's
// memory; neither this adapter nor the UI writes them to device storage or logs.
import type { InboxItem } from '../../../../packages/notifications/inbox';
import {
  checkPreferences,
  type PreferenceResponse,
  type NotificationPreferences,
} from '../../../../packages/notifications/preferences';

export interface Profile {
  displayName: string;
  dateOfBirth: string;
  region: string;
  consentVersion: string;
}
export interface Session {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  tokenType: 'Bearer';
  accountState?: 'ACTIVE' | 'WAITING_FOR_PARENT';
}
export interface Group {
  id: string;
  name: string;
  currency: string;
  status: 'forming' | 'active' | 'disabled';
  ownerId: string;
  memberCount: number;
}
export interface GroupPage {
  items: Group[];
  nextCursor?: string;
}
export interface MobileApi {
  requestCode(email: string): Promise<void>;
  verify(email: string, code: string, profile?: Profile): Promise<Session>;
  refresh(refreshToken: string): Promise<Session>;
  groups(accessToken: string, cursor?: string): Promise<GroupPage>;
  logout(accessToken: string): Promise<void>;
}

export interface OwnProfile {
  email: string;
  displayName: string;
  region: string;
}

export interface MobileInboxApi extends MobileApi {
  notices(
    accessToken: string,
    cursor?: string,
  ): Promise<{ items: InboxItem[]; nextCursor?: string }>;
  unread(accessToken: string): Promise<number>;
  /** Read the member's profile, or save a new display name first. */
  profile(accessToken: string, displayName?: string): Promise<OwnProfile>;
  markRead(accessToken: string, id: string): Promise<void>;
  preferences(accessToken: string): Promise<PreferenceResponse>;
  savePreferences(
    accessToken: string,
    preferences: NotificationPreferences,
  ): Promise<PreferenceResponse>;
}

/** An error with a safe message that can be shown to the member. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Check the server's sign-in response before trusting it. */
function session(value: unknown): Session {
  if (object(value) && typeof value.challengeId === 'string') {
    throw new ApiError(
      403,
      'MFA_REQUIRED',
      'This account needs additional verification through the admin sign-in.',
    );
  }

  if (
    !object(value) ||
    typeof value.accessToken !== 'string' ||
    !value.accessToken.trim() ||
    value.tokenType !== 'Bearer' ||
    !Number.isSafeInteger(value.expiresIn) ||
    Number(value.expiresIn) <= 0 ||
    (value.accountState !== undefined &&
      value.accountState !== 'ACTIVE' &&
      value.accountState !== 'WAITING_FOR_PARENT') ||
    (value.refreshToken !== undefined &&
      (typeof value.refreshToken !== 'string' ||
        value.refreshToken.length < 16 ||
        value.refreshToken.length > 512))
  ) {
    throw new ApiError(
      503,
      'INVALID_RESPONSE',
      'Sign-in is temporarily unavailable. Please try again.',
    );
  }

  return {
    accessToken: value.accessToken,
    tokenType: 'Bearer',
    expiresIn: Number(value.expiresIn),
    ...(value.accountState === 'WAITING_FOR_PARENT'
      ? { accountState: 'WAITING_FOR_PARENT' as const }
      : {}),
    ...(typeof value.refreshToken === 'string' ? { refreshToken: value.refreshToken } : {}),
  };
}

// Render fixed, actionable messages instead of untrusted backend detail strings.
function httpError(status: number, code: string): ApiError {
  const known: Record<string, string> = {
    PARENT_NOTIFICATION_LOCKED: 'Locked by your parent. Email and push preferences must stay on.',
    PROFILE_REQUIRED: 'Complete your profile and consent to create an account.',
    INVALID_DATE_OF_BIRTH: 'Enter a valid date of birth in YYYY-MM-DD format.',
    AGE_OUTSIDE_POLICY:
      'This birth date does not meet the current registration age policy. Check the date before continuing.',
    INVALID_OTP: 'That code is invalid or unavailable. Check it or request a new code.',
    RESEND_COOLDOWN: 'Please wait before requesting another code.',
    INVALID_EMAIL: 'Enter a valid email address.',
    ACCOUNT_BEING_ERASED:
      'This account is being deleted. You can register again when it is finished.',
  };

  const message =
    (Object.hasOwn(known, code) ? known[code] : undefined) ??
    (status === 401
      ? 'Your code or session has expired. Please sign in again.'
      : status === 403
        ? 'This action is not available for your account. Check your details or contact your group owner.'
        : status === 429
          ? 'Too many attempts. Wait a little before trying again.'
          : status === 400
            ? 'Check the details you entered and try again.'
            : 'The service is temporarily unavailable. Please try again.');

  return new ApiError(status, code, message);
}

/** Create the client for sign-in, circles and notifications. */
export function createMobileApi(
  baseUrl: string,
  transport: typeof fetch = fetch,
  timeoutMs = 10_000,
): MobileInboxApi {
  // Every request has a timeout, avoids cookie-based web sessions, and targets
  // the one configured APISIX/mock origin. No request-body logging is added.
  async function request(
    path: string,
    method: string,
    body?: unknown,
    token?: string,
  ): Promise<unknown> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);

    try {
      const response = await transport(`${baseUrl}${path}`, {
        method,
        credentials: 'omit',
        signal: abort.signal,
        headers: {
          Accept: 'application/json',
          'X-CircleUp-Client': 'mobile',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

      if (!response.ok) {
        let code = 'REQUEST_FAILED';

        try {
          const problem: unknown = await response.json();
          if (object(problem) && typeof problem.code === 'string') code = problem.code;
        } catch {
          /* Non-JSON failures still use a safe status message. */
        }

        throw httpError(response.status, code);
      }

      if (response.status === 204) return undefined;

      try {
        return await response.json();
      } catch {
        throw new ApiError(
          503,
          'INVALID_RESPONSE',
          'The service returned an unreadable response. Please try again.',
        );
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        0,
        'NETWORK_UNAVAILABLE',
        'Cannot connect. Check your connection and try again.',
      );
    } finally {
      clearTimeout(timer);
    }
  }

  /** Refuse an incomplete settings answer before a screen can show or save it. */
  function settings(value: unknown): PreferenceResponse {
    try {
      return {
        ...checkPreferences(value),
        ...(object(value) && value.lockedByParent === true ? { lockedByParent: true } : {}),
      };
    } catch {
      throw new ApiError(
        503,
        'INVALID_RESPONSE',
        'The service returned unreadable settings. Please try again.',
      );
    }
  }

  return {
    /** Ask Identity to email a sign-in code. */
    async requestCode(email) {
      const result = await request('/auth/otp/request', 'POST', { email });
      if (!object(result) || result.accepted !== true)
        throw new ApiError(503, 'INVALID_RESPONSE', 'Could not request a code. Please try again.');
    },

    /** Exchange the emailed code for a session. */
    async verify(email, code, profile) {
      return session(
        await request('/auth/otp/verify', 'POST', {
          email,
          code,
          admin: false,
          ...(profile ? { profile } : {}),
        }),
      );
    },

    /** Replace the session. The server must return a new refresh token each time. */
    async refresh(refreshToken) {
      const result = session(await request('/auth/session/refresh', 'POST', { refreshToken }));

      if (!result.refreshToken || result.refreshToken === refreshToken) {
        throw new ApiError(
          401,
          'INVALID_ROTATION',
          'Your session could not be renewed. Please sign in again.',
        );
      }

      return result;
    },

    /** Load one page of the member's circles. */
    async groups(accessToken, cursor) {
      const result = await request(
        `/groups?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        'GET',
        undefined,
        accessToken,
      );

      if (
        !object(result) ||
        !Array.isArray(result.items) ||
        (result.nextCursor !== undefined &&
          (typeof result.nextCursor !== 'string' || !result.nextCursor))
      ) {
        throw new ApiError(
          503,
          'INVALID_RESPONSE',
          'Could not load your groups. Please try again.',
        );
      }

      const items: Group[] = result.items.map((group: unknown) => {
        if (
          !object(group) ||
          typeof group.id !== 'string' ||
          !uuid.test(group.id) ||
          typeof group.ownerId !== 'string' ||
          !uuid.test(group.ownerId) ||
          typeof group.name !== 'string' ||
          typeof group.currency !== 'string' ||
          !/^[A-Z]{3}$/.test(group.currency) ||
          !['forming', 'active', 'disabled'].includes(String(group.status)) ||
          !Number.isSafeInteger(group.memberCount) ||
          Number(group.memberCount) < 0
        ) {
          throw new ApiError(
            503,
            'INVALID_RESPONSE',
            'Could not load your groups. Please try again.',
          );
        }

        return {
          id: group.id,
          name: group.name,
          ownerId: group.ownerId,
          currency: group.currency,
          status: group.status as Group['status'],
          memberCount: Number(group.memberCount),
        };
      });

      return {
        items,
        ...(typeof result.nextCursor === 'string' ? { nextCursor: result.nextCursor } : {}),
      };
    },

    /** Load one page of notifications. */
    async notices(accessToken, cursor) {
      const result = await request(
        `/notifications?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        'GET',
        undefined,
        accessToken,
      );

      const invalid = () =>
        new ApiError(503, 'INVALID_RESPONSE', 'Could not load notifications. Please try again.');

      if (
        !object(result) ||
        !Array.isArray(result.items) ||
        (result.nextCursor !== undefined &&
          (typeof result.nextCursor !== 'string' || !result.nextCursor))
      ) {
        throw invalid();
      }

      const items: InboxItem[] = result.items.map((notice: unknown) => {
        if (
          !object(notice) ||
          typeof notice.id !== 'string' ||
          !uuid.test(notice.id) ||
          typeof notice.kind !== 'string' ||
          !notice.kind ||
          typeof notice.title !== 'string' ||
          typeof notice.read !== 'boolean' ||
          typeof notice.createdAt !== 'string' ||
          !Number.isFinite(Date.parse(notice.createdAt)) ||
          (notice.groupId !== undefined &&
            (typeof notice.groupId !== 'string' || !uuid.test(notice.groupId))) ||
          (notice.pollId !== undefined &&
            (typeof notice.pollId !== 'string' || !uuid.test(notice.pollId) ||
              typeof notice.groupId !== 'string' || !uuid.test(notice.groupId)))
        ) {
          throw invalid();
        }

        return {
          id: notice.id,
          kind: notice.kind,
          title: notice.title,
          read: notice.read,
          createdAt: notice.createdAt,
          ...(typeof notice.groupId === 'string' ? { groupId: notice.groupId } : {}),
          ...(typeof notice.pollId === 'string' ? { pollId: notice.pollId } : {}),
        };
      });

      return {
        items,
        ...(typeof result.nextCursor === 'string' ? { nextCursor: result.nextCursor } : {}),
      };
    },

    /** Count every unread notification, including pages not loaded yet. */
    async unread(accessToken) {
      const result = await request('/notifications/unread-count', 'GET', undefined, accessToken);

      if (!object(result) || !Number.isSafeInteger(result.count) || (result.count as number) < 0) {
        throw new ApiError(503, 'INVALID_RESPONSE', 'Could not count notifications. Please try again.');
      }

      return result.count as number;
    },

    /** Load the profile, or change the display name, which is the only editable field. */
    async profile(accessToken, displayName) {
      const result = await request(
        '/auth/profile',
        displayName === undefined ? 'GET' : 'PATCH',
        displayName === undefined ? undefined : { displayName },
        accessToken,
      );

      if (
        !object(result) ||
        typeof result.email !== 'string' ||
        typeof result.displayName !== 'string' ||
        typeof result.region !== 'string'
      ) {
        throw new ApiError(503, 'INVALID_RESPONSE', 'Could not load your profile. Please try again.');
      }

      return { email: result.email, displayName: result.displayName, region: result.region };
    },

    /** Mark one notification as read. */
    async markRead(accessToken, id) {
      if (!uuid.test(id)) throw new ApiError(400, 'INVALID_IDENTIFIER', 'Invalid notification.');
      await request(`/notifications/${id}/read`, 'PUT', undefined, accessToken);
    },

    /** Load the member's notification settings. */
    async preferences(accessToken) {
      return settings(await request('/notifications/preferences', 'GET', undefined, accessToken));
    },

    /** Replace the member's notification settings with a complete set. */
    async savePreferences(accessToken, preferences) {
      return settings(
        await request('/notifications/preferences', 'PUT', preferences, accessToken),
      );
    },

    async logout(accessToken) {
      await request('/auth/session', 'DELETE', undefined, accessToken);
    },
  };
}
