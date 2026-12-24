import { describe, expect, it, vi } from 'vitest';
import { createEventApi } from '../packages/events-ui/api';

const key = 'unique-call-attempt-key';
const session = { identity: undefined, access: vi.fn(async () => 'test-member') };
const call = { callId: '55555555-5555-4555-8555-555555555555', expiresAt: '2030-01-01T00:00:00Z' };

describe('Event call transport', () => {
  it.each(['audio', 'video'] as const)('sends only %s mode and reauthorizes retries', async mode => {
    const send = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce(Response.json(call, { status: 201 }));
    const api = createEventApi({ origin: '', groupId: 'circle', session, fetch: send });
    await expect(api.startCall('event', mode, key)).rejects.toThrow('connection lost');
    await expect(api.startCall('event', mode, key)).resolves.toEqual(call);
    for (const [url, options] of send.mock.calls) {
      expect(url).toBe('/v1/groups/circle/events/event/call');
      expect(options).toMatchObject({
        method: 'POST', credentials: 'omit', cache: 'no-store', body: JSON.stringify({ mode }),
        headers: { Authorization: 'Bearer test-member', 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      });
    }
  });

  it.each([400, 401, 403, 404, 409, 503])('preserves HTTP %i for the screen', async status => {
    const code = status === 409 ? 'CALL_ALREADY_ACTIVE' : 'REQUEST_FAILED';
    const api = createEventApi({ origin: '', groupId: 'circle', session,
      fetch: async () => Response.json({ code }, { status }) });
    await expect(api.startCall('event', 'audio', key)).rejects.toMatchObject({ status, code });
  });

  it.each([{}, { ...call, callId: 'bad' }, { ...call, expiresAt: 'bad' }])('rejects unusable call results', async result => {
    const api = createEventApi({ origin: '', groupId: 'circle', session,
      fetch: async () => Response.json(result, { status: 201 }) });
    await expect(api.startCall('event', 'video', key)).rejects.toThrow('Invalid event call response');
  });

  it('skips transport when authorization fails', async () => {
    const send = vi.fn<typeof fetch>();
    const api = createEventApi({ origin: '', groupId: 'circle', fetch: send, session: {
      identity: undefined, access: async () => { throw Object.assign(new Error('expired'), { status: 401 }); },
    } });
    await expect(api.startCall('event', 'audio', key)).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
  });
});
