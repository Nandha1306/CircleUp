import {
  readMemberIdentity,
  type MemberSessionAccess,
  type Guardianship,
} from '../../../../packages/member-ui/session';
import type { LoginController } from '../auth/controller';

type ParentSession = MemberSessionAccess & {
  guardianship(): Promise<Guardianship>;
  answerChild(id: string, decision: 'accept' | 'decline'): Promise<void>;
  endLink(id: string): Promise<void>;
};

/** Adapt the existing login owner; feature screens never keep a second refresh credential. */
export async function controllerMemberSession(
  controller: Pick<LoginController, 'accessToken'>,
  origin = '',
): Promise<ParentSession> {
  const identity = readMemberIdentity(await controller.accessToken());
  const identityOrigin = origin.replace(/\/v1$/, '');

  const currentToken = async () => {
    const token = await controller.accessToken();
    const current = readMemberIdentity(token);

    if (current.userId !== identity.userId || current.sessionId !== identity.sessionId) {
      throw new Error('Session changed');
    }

    return token;
  };

  const call = async (path: string, method = 'GET', body?: object) => {
    const token = await currentToken();
    const response = await fetch(identityOrigin + '/v1/auth/' + path, {
      method,
      credentials: 'omit',
      headers: {
        Authorization: 'Bearer ' + token,
        'X-CircleUp-Client': 'mobile',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      throw Object.assign(new Error('Identity request denied or unavailable.'), {
        status: response.status,
      });
    }

    const result = response.status === 204 ? undefined : await response.json();

    // A response from the previous account must not update the next account's screen.
    await currentToken();
    return result;
  };

  return {
    identity,
    access(signal) {
      if (signal?.aborted) return Promise.reject(new Error('Request cancelled'));
      return controller.accessToken();
    },
    guardianship: () => call('guardianship') as Promise<Guardianship>,
    answerChild: (id, decision) => call('guardian-links/' + encodeURIComponent(id) + '/decision', 'POST', {
      decision,
      ...(decision === 'accept' ? { consentVersion: 'v1' } : {}),
    }) as Promise<void>,
    endLink: id => call('guardian-links/' + encodeURIComponent(id), 'DELETE') as Promise<void>,
  };
}
