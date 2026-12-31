import { afterEach, expect, it, vi } from 'vitest';
import { PendingDeclines, declineSession } from '../apps/mobile/features/calls/pending-decline';
import { CallError } from '../packages/calls-ui/model';
import type { RingingCall } from '../packages/calls-ui/ringer';

const call = (): RingingCall => ({
  circle: { id: 'synthetic-circle', name: 'Synthetic', status: 'active' },
  call: {
    id: 'synthetic-call', mode: 'audio', status: 'ringing', startedBy: 'caller',
    response: 'none', declinedCount: 0, expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ringsUntil: new Date(Date.now() + 10_000).toISOString(),
  },
});
const queues: PendingDeclines[] = [];
function queue(send: (call: RingingCall) => Promise<void>, current = () => true) {
  const quiet = vi.fn();
  const value = new PendingDeclines({ send, current, quiet });
  queues.push(value);
  return { value, quiet };
}
afterEach(() => {
  queues.splice(0).forEach(value => value.close());
  vi.useRealTimers();
});

it('keeps one cold or warm action per exact call, including repeated taps while pending or completed', async () => {
  const send = vi.fn(async () => {});
  const { value, quiet } = queue(send);
  const target = call();
  value.add(target);
  value.add(target);
  await Promise.resolve();
  value.add(target);
  expect(send).toHaveBeenCalledExactlyOnceWith(target);
  expect(quiet).toHaveBeenCalledExactlyOnceWith(target.call.id);
});

it('recovers from an offline failure while retaining the original call and deadline', async () => {
  vi.useFakeTimers();
  const send = vi.fn().mockRejectedValueOnce(new CallError(503, 'DEPENDENCY_UNAVAILABLE')).mockResolvedValueOnce(undefined);
  const { value, quiet } = queue(send);
  const target = call();
  value.add(target);
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][0]).toBe(target);
  expect(send.mock.calls[1][0]).toBe(target);
  expect(quiet).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(4000);
  expect(send).toHaveBeenCalledTimes(2);
});

it.each([401, 403, 404, 409])('does not retry terminal refusal %s', async status => {
  vi.useFakeTimers();
  const send = vi.fn().mockRejectedValue(new CallError(status, 'DENIED'));
  const { value } = queue(send);
  value.add(call());
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).toHaveBeenCalledOnce();
});

it('stops retrying after logout or session replacement, even with a request in flight', async () => {
  vi.useFakeTimers();
  let current = true;
  let reject!: (error: unknown) => void;
  const send = vi.fn(() => new Promise<void>((_resolve, failed) => { reject = failed; }));
  const { value } = queue(send, () => current);
  value.add(call());
  current = false;
  reject(new CallError(503, 'OFFLINE'));
  await vi.advanceTimersByTimeAsync(3000);
  expect(send).toHaveBeenCalledOnce();
});

it('never sends expired choices, and retries cannot cross expiry or unmount', async () => {
  vi.useFakeTimers();
  const send = vi.fn().mockRejectedValue(new CallError(503, 'OFFLINE'));
  const { value } = queue(send);
  const expired = call();
  expired.call.ringsUntil = new Date(Date.now() - 1).toISOString();
  value.add(expired);
  expect(send).not.toHaveBeenCalled();
  const short = call();
  short.call.ringsUntil = new Date(Date.now() + 1500).toISOString();
  value.add(short);
  await vi.advanceTimersByTimeAsync(4000);
  expect(send).toHaveBeenCalledTimes(2);
  value.close();
  value.add(call());
  expect(send).toHaveBeenCalledTimes(2);
});

const token = (user = 'recipient', session = 'session-one', expires = Date.now() + 60_000) =>
  'synthetic.' + Buffer.from(JSON.stringify({ sub: user, sid: session, email: 'synthetic@example.test', exp: expires / 1000 })).toString('base64url') + '.synthetic';
const identity = { userId: 'recipient', sessionId: 'session-one', email: 'synthetic@example.test', expiresAt: Date.now() + 60_000 };
it('uses a restored/refreshed valid token without storing another credential', async () => {
  const value = token();
  const access = vi.fn(async () => value);
  expect(await declineSession({ identity, access }, () => true).access()).toBe(value);
  expect(access).toHaveBeenCalledOnce();
});
it.each([token('another'), token('recipient', 'another-session'), token('recipient', 'session-one', Date.now() - 1)])(
  'refuses a token for a switched identity/session or an expired login', async value => {
    await expect(declineSession({ identity, access: async () => value }, () => true).access())
      .rejects.toMatchObject({ status: 401 });
  },
);
it('checks the login again after asynchronous refresh finishes', async () => {
  let current = true;
  let resolve!: (token: string) => void;
  const pending = declineSession({ identity, access: () => new Promise<string>(done => { resolve = done; }) }, () => current).access();
  current = false;
  resolve(token());
  await expect(pending).rejects.toMatchObject({ status: 401 });
});

it('refuses an action whose ringing deadline passes during token refresh', async () => {
  vi.useFakeTimers();
  const until = Date.now() + 100;
  let resolve!: (token: string) => void;
  const pending = declineSession({
    identity,
    access: () => new Promise<string>(done => { resolve = done; }),
  }, () => Date.now() < until).access();
  await vi.advanceTimersByTimeAsync(101);
  resolve(token());
  await expect(pending).rejects.toMatchObject({ status: 401 });
});
