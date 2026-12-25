import { describe, expect, it, vi } from 'vitest';
import { createEventApi } from '../packages/events-ui/api';

const session = { identity: undefined, access: vi.fn(async () => 'member-token') };
const eventId = '55555555-5555-4555-8555-555555555555';
const key = 'stable-notification-attempt-key';

describe('Event notification transport', () => {
  it('posts only the notify action and accepts a 202 acknowledgement', async () => {
    const send = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce(Response.json({ action: 'notify' }, { status: 202 }));
    const api = createEventApi({ origin: '', groupId: 'circle', session, fetch: send });

    await expect(api.notify(eventId, key)).rejects.toThrow('connection lost');
    await expect(api.notify(eventId, key)).resolves.toEqual({ action: 'notify' });
    for (const [url, options] of send.mock.calls) {
      expect(url).toBe(`/v1/groups/circle/events/${eventId}/announce`);
      expect(options).toMatchObject({
        method: 'POST', credentials: 'omit', cache: 'no-store', body: JSON.stringify({ action: 'notify' }),
        headers: {
          Authorization: 'Bearer member-token',
          'Idempotency-Key': key,
          'Content-Type': 'application/json',
        },
      });
    }
  });

  it.each([400, 401, 403, 404, 409, 429, 503])('preserves HTTP %i for notification handling', async status => {
    const code = status === 429 ? 'RATE_LIMITED' : 'REQUEST_FAILED';
    const api = createEventApi({ origin: '', groupId: 'circle', session,
      fetch: async () => Response.json({ code }, { status }) });

    await expect(api.notify(eventId, key)).rejects.toMatchObject({ status, code });
  });

  it('rejects a 202 response that does not acknowledge notify', async () => {
    const api = createEventApi({ origin: '', groupId: 'circle', session,
      fetch: async () => Response.json({ action: 'call' }, { status: 202 }) });

    await expect(api.notify(eventId, key)).rejects.toThrow('Invalid event notification response');
  });

  it('does not send when session authorization fails', async () => {
    const send = vi.fn<typeof fetch>();
    const api = createEventApi({ origin: '', groupId: 'circle', fetch: send, session: {
      identity: undefined,
      access: async () => { throw Object.assign(new Error('expired'), { status: 401 }); },
    } });

    await expect(api.notify(eventId, key)).rejects.toMatchObject({ status: 401 });
    expect(send).not.toHaveBeenCalled();
  });
});
