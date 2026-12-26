import { createGuardianApi } from '../../../../packages/member-ui/guardians';
import type { LoginController } from './controller';

/** Reuse the native login owner; parent links never create another token store. */
export function controllerGuardianApi(controller: LoginController, baseUrl: string) {
  const epoch = controller.sessionEpoch;

  return createGuardianApi({
    origin: baseUrl.replace(/\/v1$/, ''),
    platform: 'mobile',
    access: signal => controller.guardianAccess(signal),
    refresh: signal => controller.checkParentApproval(signal),
    current: () => controller.sessionEpoch === epoch,
    unauthorized: () => controller.endGuardianSession(),
  });
}
