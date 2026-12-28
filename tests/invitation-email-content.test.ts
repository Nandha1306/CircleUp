import { describe, expect, it } from 'vitest';
import { inviteLetters } from '../services/notifications/src/invite-emails';
import type { Job } from '../services/notifications/src/delivery';

const job: Job = {
  event_id: '11111111-1111-4111-8111-111111111111', kind: 'invite.created',
  reference_id: '22222222-2222-4222-8222-222222222222', attempts: 1,
};
describe('invitation content privacy', () => {
  it('uses the sign-in origin without a bearer invitation fragment', async () => {
    const build = inviteLetters(async () => ({
      recipient: 'synthetic@example.test', groupName: 'Synthetic circle',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    }), 'https://circleup.example.test');
    const letter = await build(job);
    expect(letter?.text).toContain('https://circleup.example.test');
    expect(letter?.text).not.toContain('/join#');
    expect(letter?.text).not.toContain(job.reference_id);
  });
  it('does not resolve or send OTP jobs through the invitation-only adapter', async () => {
    let calls = 0;
    const build = inviteLetters(async () => { calls++; return undefined; }, 'https://circleup.example.test');
    expect(await build({ ...job, kind: 'otp.requested' })).toBeUndefined();
    expect(calls).toBe(0);
  });
  it('suppresses an invitation that is no longer available', async () => {
    expect(await inviteLetters(async () => undefined, 'https://circleup.example.test')(job)).toBeUndefined();
  });
});
