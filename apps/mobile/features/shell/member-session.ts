import { readMemberIdentity, type MemberSessionAccess } from '../../../../packages/member-ui/session';
import type { LoginController } from '../auth/controller';

/** Adapt the existing login owner; feature screens never keep a second refresh credential. */
export async function controllerMemberSession(
  controller: Pick<LoginController, 'accessToken'>,
): Promise<MemberSessionAccess> {
  const identity = readMemberIdentity(await controller.accessToken());

  return {
    identity,

    /** Hand out the login controller's current access token. */
    access(signal) {
      if (signal?.aborted) return Promise.reject(new Error('Request cancelled'));
      return controller.accessToken();
    },
  };
}
