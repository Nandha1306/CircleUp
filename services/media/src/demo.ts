import { MediaError } from './errors.js';
import type { MediaAccess } from './access.js';

export const demoGroup = '00000000-0000-4000-8000-000000000003';
export const demoUser = '00000000-0000-4000-8000-000000000001';
export const demoToken = 'local-media-demo-member';
export const demoAdmin = '00000000-0000-4000-8000-000000000004';
export const demoAdminToken = 'local-media-demo-admin';

export function assertLocalDemo() {
  if (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production') {
    throw new Error('Media demo adapters require non-production loopback development mode');
  }
}

export const demoAccess: MediaAccess = {
  async authenticate(authorization?: string) {
    assertLocalDemo();
    if (authorization === `Bearer ${demoAdminToken}`) return demoAdmin;
    if (authorization !== `Bearer ${demoToken}`) throw new MediaError(401, 'UNAUTHENTICATED', 'Use a local demo token');
    return demoUser;
  },
  async membership(_userId: string, groupId: string) {
    assertLocalDemo();
    return { active: groupId === demoGroup, role: 'member', groupFeaturesAvailable: true, region: 'IN' };
  },
  async authorizeAdmin(userId) {
    assertLocalDemo();
    if (userId !== demoAdmin) throw new MediaError(403, 'ADMIN_REQUIRED', 'Scoped administrator required');
  },
};
