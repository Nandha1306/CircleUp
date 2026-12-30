import type { MemberSessionAccess } from '../member-ui/session';
import type { JoinApprovalList } from './JoinApprovals';

/** A circle a teen belongs to. */
export interface ChildCircle {
  id: string;
  name: string;
  status: string;
  memberCount: number;
  role: 'owner' | 'member';
  /** Present only for a school class: did a parent let the teacher see this teen there? */
  teacherMaySeeLocation?: boolean;
}

/** A teen linked to the signed-in parent. */
export interface FamilyChild {
  id: string;
  displayName: string;
  groups: ChildCircle[];
}

// Readable message for each refusal status from Groups.
const messages: Record<number, string> = {
  401: 'Your session ended. Sign in again.',
  403: 'The joining rules changed, so this can no longer be approved.',
  404: 'This is no longer available. Refresh to see the latest.',
  409: 'This changed in the meantime, or the circle is full. Refresh to see the latest.',
};

/** Talk to Groups as the signed-in parent. */
export function createFamilyApi({
  origin,
  notificationsOrigin = origin,
  session,
  fetch: send,
}: {
  origin: string;
  notificationsOrigin?: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}) {
  /** Send one authenticated request and turn a refusal into a message people can act on. */
  async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
    const response = await (send ?? fetch)(origin + '/v1/groups' + path, {
      method,
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: 'Bearer ' + (await session.access()),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      throw new Error(messages[response.status] ?? 'Circles are unavailable. Try again shortly.');
    }

    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  async function lockRequest<T>(childId: string, method = 'GET'): Promise<T> {
    const identity = session.identity;
    if (!identity) throw new Error('Sign in again to manage notification settings.');
    const token = await session.access();
    if (
      !session.identity ||
      session.identity.userId !== identity.userId ||
      session.identity.sessionId !== identity.sessionId
    ) {
      throw new Error('Your signed-in account changed. Try again.');
    }

    const response = await (send ?? fetch)(
      notificationsOrigin + '/v1/notifications/children/' + encodeURIComponent(childId) + '/parent-lock',
      {
        method,
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(10_000),
        headers: { Authorization: 'Bearer ' + token },
      },
    );

    if (!response.ok) {
      if (response.status === 403) throw new Error('Only a current parent can change this notice lock.');
      throw new Error('Notification lock could not be checked. Try again shortly.');
    }

    if (
      !session.identity ||
      session.identity.userId !== identity.userId ||
      session.identity.sessionId !== identity.sessionId
    ) {
      throw new Error('Your signed-in account changed. Try again.');
    }

    return await response.json() as T;
  }

  return {
    /** List the linked teens and their circles. */
    children: async () => (await request<{ items: FamilyChild[] }>('/children')).items,

    /** List the join requests waiting for an answer. */
    approvals: () => request<JoinApprovalList>('/join-approvals'),

    /** Approve or decline a teen's join request. */
    decide: (id: string, decision: 'accept' | 'decline') =>
      request<void>('/join-approvals/' + id, 'POST', { decision }),

    /** Let the teacher of a class see this teen's shared position, or take that back. */
    allowLocation: (childId: string, groupId: string, allow: boolean) =>
      request<void>(`/children/${childId}/groups/${groupId}/location`, allow ? 'PUT' : 'DELETE'),

    /** Remove a teen from a circle. */
    remove: (childId: string, groupId: string) =>
      request<void>(`/children/${childId}/groups/${groupId}`, 'DELETE'),

    /** Read the caller's switch without exposing another parent's identity. */
    notificationLock: (childId: string) =>
      lockRequest<{ enabledByMe: boolean; enabled: boolean }>(childId),

    /** Toggle only the caller's own lock row. */
    setNotificationLock: (childId: string, enabled: boolean) =>
      lockRequest<{ enabledByMe: boolean; enabled: boolean }>(childId, enabled ? 'PUT' : 'DELETE'),
  };
}
