import { MediaError, type MediaPolicy } from './reservations.js';

export const demoGroup = '00000000-0000-4000-8000-000000000003';
export const demoUser = '00000000-0000-4000-8000-000000000001';
export const demoToken = 'local-media-demo-member';

export function assertLocalDemo() {
  if (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production') {
    throw new Error('Media demo adapters require non-production loopback development mode');
  }
}

export const demoAccess = {
  async authenticate(authorization?: string) {
    assertLocalDemo();
    if (authorization !== `Bearer ${demoToken}`) throw new MediaError(401, 'UNAUTHENTICATED', 'Use the local demo member token');
    return demoUser;
  },
  async authorize(_userId: string, groupId: string): Promise<MediaPolicy> {
    assertLocalDemo();
    if (groupId !== demoGroup) throw new MediaError(403, 'NOT_A_MEMBER', 'Demo member cannot access this group');
    // Fixture limits for demonstrations; real limits come from effective policy.
    return { imageMaxBytes: 10_000_000, groupStorageMaxBytes: 20_000_000 };
  },
};
