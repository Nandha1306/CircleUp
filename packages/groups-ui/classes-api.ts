import type { MemberSessionAccess } from '../member-ui/session';
import type { InviteEmailStatus } from './invite-share';
import type { RosterCreated } from './roster';

/** One student's progress across invitations and membership for a class. */
export type StudentStatus =
  | 'invited'
  | 'expired'
  | 'declined'
  | 'joined'
  | 'waiting_for_parent'
  | 'left';

/** One roster entry shown on the teacher's Classes screen. */
export interface ClassStudent {
  email: string;
  displayName?: string;
  status: StudentStatus;
}

/** One school class owned by the signed-in teacher. */
export interface SchoolClass {
  id: string;
  name: string;
  status: string;
  memberCount: number;
  students: ClassStudent[];
}

/** The link returned when a teacher issues a fresh email invitation. */
export interface NewStudentInvite {
  id: string;
  expiresAt: string;
  status: string;
  link: string;
  emailStatus?: InviteEmailStatus;
}

/** Readable status labels shown next to each student. */
export const studentStatusLabels: Record<StudentStatus, string> = {
  joined: 'Joined',
  invited: 'Invited',
  waiting_for_parent: 'Waiting for a parent',
  expired: 'Invitation expired',
  declined: 'Declined',
  left: 'Left',
};

/** Return the readable text for one student status. */
export function studentStatusText(status: StudentStatus): string {
  return studentStatusLabels[status];
}

/** Error thrown when Groups answers with an HTTP failure status. */
export class ClassesApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// Readable message for each refusal status from Groups.
const messages: Record<number, string> = {
  401: 'Your session ended. Sign in again.',
  403: 'Only teachers have classes. Ask an administrator to mark your account as a teacher.',
  404: 'This class is no longer available. Refresh to see the latest.',
  409: 'This changed in the meantime. Refresh to see the latest.',
};

/** Talk to Groups as the signed-in teacher. */
export function createClassesApi({
  origin,
  session,
  fetch: send,
}: {
  origin: string;
  session: MemberSessionAccess;
  fetch?: typeof fetch;
}) {
  /** Send one authenticated request and turn a refusal into a readable error. */
  async function request<T>(path: string, method = 'GET', body?: object): Promise<T> {
    const userId = session.identity?.userId;
    const sessionId = session.identity?.sessionId;
    const checkSession = () => {
      if (!userId || !sessionId || session.identity?.userId !== userId || session.identity?.sessionId !== sessionId) {
        throw new ClassesApiError(401, messages[401]);
      }
    };
    checkSession();
    const token = await session.access();
    checkSession();
    const response = await (send ?? fetch)(origin + '/v1/groups' + path, {
      method,
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: 'Bearer ' + token,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    checkSession();
    if (!response.ok) {
      throw new ClassesApiError(
        response.status,
        messages[response.status] ?? 'Classes are unavailable. Try again shortly.',
      );
    }

    const result = (await response.json()) as T;
    checkSession();
    return result;
  }

  return {
    /** The server determines whether this roster is a school class from the current teacher grant. */
    createRoster: (name: string, roster: string) => request<RosterCreated>('/roster', 'POST', { name, roster }),
    /** List every school class owned by the signed-in teacher. */
    list: async () => (await request<{ items: SchoolClass[] }>('/classes')).items,

    /** Create a fresh email-bound invitation for one student. */
    reinvite: (groupId: string, email: string) =>
      request<NewStudentInvite>(`/${groupId}/invites`, 'POST', {
        channel: 'email',
        email,
      }),
  };
}
