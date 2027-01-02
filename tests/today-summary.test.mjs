import { afterEach, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [] }));
const service = vi.hoisted(() => ({ list: vi.fn(), balances: vi.fn(), answer: vi.fn(), chatList: vi.fn() }));
vi.mock('react', () => {
  const slot = initial => runtime.slots[runtime.cursor++] ??= { value: initial };
  const same = (before, next) => before?.every((value, index) => Object.is(value, next[index]));
  return {
    useState: initial => {
      const held = slot(initial);
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useRef: initial => slot({ current: initial }).value,
    useMemo: (create, deps) => {
      const held = slot({}).value;
      if (!same(held.deps, deps)) Object.assign(held, { deps, value: create() });
      return held.value;
    },
    useEffect: (effect, deps) => {
      const held = slot({}).value;
      if (same(held.deps, deps)) return;
      held.cleanup?.();
      held.deps = deps;
      held.cleanup = effect();
      runtime.cleanups.push(() => held.cleanup?.());
    },
  };
});
vi.mock('../packages/events-ui/api', () => ({ createEventApi: ({ groupId }) => ({
  list: (...args) => service.list(groupId, ...args), answer: (...args) => service.answer(groupId, ...args),
}) }));
vi.mock('../packages/expenses-ui/api', () => ({ createExpenseApi: ({ groupId }) => ({
  balances: (...args) => service.balances(groupId, ...args),
}) }));
vi.mock('../packages/chat-ui/api', () => ({ createChatApi: ({ groupId }) => ({ list: (...args) => service.chatList(groupId, ...args) }) }));
import { useToday } from '../packages/groups-ui/useToday';

const session = { identity: { userId: 'me', sessionId: 'fixture' } };
const availability = { events: true, expenses: true };
const event = id => ({ id, details: { title: id, startsAt: new Date(Date.now() + 3600000).toISOString() }, rsvpCounts: { yes: 2, maybe: 1, no: 0 } });
function draw(groupId = 'first', features = availability, chatOrigin) {
  runtime.cursor = 0;
  return useToday({ groupId, session, availability: features, chatOrigin });
}
const flush = async () => { for (let count = 0; count < 8; count++) await Promise.resolve(); };
afterEach(() => {
  runtime.cleanups.forEach(cleanup => cleanup());
  runtime.slots = [];
  runtime.cleanups = [];
  vi.resetAllMocks();
});

it('shows the nearest future event, excludes cancelled/past events and saves an RSVP', async () => {
  service.list.mockResolvedValue({ items: [event('later'), { ...event('cancelled'), cancelledAt: 'today' },
    { ...event('past'), details: { startsAt: '2000-01-01' } }] });
  service.balances.mockResolvedValue({ currency: 'INR', balances: [{ userId: 'me', netMinor: '1200' }] });
  service.answer.mockResolvedValue({ ...event('later'), rsvpCounts: { yes: 3, maybe: 1, no: 0 } });
  draw(); await flush();
  expect(draw().upcoming.map(item => item.id)).toEqual(['later']);
  await draw().answer('yes');
  expect(draw().upcoming[0].rsvpCounts.yes).toBe(3);
  expect(draw().message).toBe('Answer saved.');
  expect(service.answer.mock.calls[0][3]).toBeInstanceOf(AbortSignal);
});

it('keeps the new circle when an older request finishes late', async () => {
  let finish;
  service.list.mockImplementation(group => group === 'first' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ items: [event('second-event')] }));
  service.balances.mockResolvedValue({ currency: 'INR', balances: [] });
  draw(); draw('second'); await flush();
  finish({ items: [event('stale-event')] }); await flush();
  expect(draw('second').upcoming[0].id).toBe('second-event');
  expect(service.list.mock.calls[0][2].aborted).toBe(true);
});

it('reports a partial failure, retains successful data and retries', async () => {
  service.list.mockResolvedValue({ items: [event('plan')] });
  service.balances.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ currency: 'INR', balances: [] });
  draw(); await flush();
  expect(draw().error).toContain('could not load');
  expect(draw().upcoming[0].id).toBe('plan');
  draw().reload(); draw(); await flush();
  expect(draw().error).toBe('');
  expect(draw().balances.currency).toBe('INR');
});

it('does not fetch disabled features and cancels an RSVP when the circle changes', async () => {
  draw('first', { events: false, expenses: false }); await flush();
  expect(service.list).not.toHaveBeenCalled();
  expect(service.balances).not.toHaveBeenCalled();
  service.list.mockResolvedValue({ items: [event('plan')] });
  service.balances.mockResolvedValue({ currency: 'INR', balances: [] });
  service.answer.mockImplementation((_group, _id, _choice, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
  draw(); await flush();
  const pending = draw().answer('yes');
  draw('second'); await pending; await flush();
  expect(draw('second').message).toBe('');
  expect(draw('second').busy).toBe(false);
});

it('reads only the recent chat preview and never requests disabled chat', async () => {
  service.list.mockResolvedValue({ items: [] });
  service.balances.mockResolvedValue({ currency: 'INR', balances: [] });
  service.chatList.mockResolvedValue({ items: ['new', 'middle', 'old', 'older'].map(id => ({ id })) });
  draw('first', { ...availability, chat: false }, ''); await flush();
  expect(service.chatList).not.toHaveBeenCalled();
  draw('first', { ...availability, chat: true }, ''); await flush();
  expect(draw('first', { ...availability, chat: true }, '').recentChat.map(message => message.id)).toEqual(['old', 'middle', 'new']);
  expect(service.chatList.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
});

it('cancels an old circle chat preview and ignores its late response', async () => {
  let finish;
  service.list.mockResolvedValue({ items: [] });
  service.balances.mockResolvedValue({ currency: 'INR', balances: [] });
  service.chatList.mockImplementation(group => group === 'first' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ items: [{ id: 'current' }] }));
  const features = { ...availability, chat: true };
  draw('first', features, '');
  draw('second', features, ''); await flush();
  finish({ items: [{ id: 'private-old' }] }); await flush();
  expect(draw('second', features, '').recentChat.map(message => message.id)).toEqual(['current']);
  expect(service.chatList.mock.calls[0][1].aborted).toBe(true);
});
