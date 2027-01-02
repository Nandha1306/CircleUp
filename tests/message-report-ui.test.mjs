import { isValidElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({ slots: [], cursor: 0, cleanups: [] }));
const adminApi = vi.hoisted(() => vi.fn());
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => {
    const index = hooks.cursor++;
    hooks.slots[index] ??= { value: initial };
    return hooks.slots[index];
  };
  const effect = (work, deps) => {
    const held = slot({}).value;
    if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
    held.cleanup?.(); held.deps = deps; held.cleanup = work();
    hooks.cleanups.push(() => held.cleanup?.());
  };
  const mocked = { ...actual,
    useState: initial => { const held = slot(initial); return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }]; },
    useRef: initial => slot({ current: initial }).value,
    useEffect: effect, useLayoutEffect: effect,
  };
  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  ScrollView: 'NativeScroll', Text: 'NativeText', View: 'NativeView', TextInput: 'NativeInput',
  StyleSheet: { create: value => value },
}));
vi.mock('../apps/mobile/MemberControls', () => ({ memberControls: { Button: 'NativeButton', Line: 'NativeLine' } }));
// The photo part loads Expo, which cannot run in Node.
vi.mock('../apps/mobile/features/ChatPhoto', () => ({ ChatPhoto: () => null, PhotoDraft: () => null }));
vi.mock('../packages/chat-ui/useChat', () => ({ maxMessageLength: 2000, useChat: () => ({ photo: {},
  messages: [{ id: 'other-message', author: 'Synthetic Ana', body: 'Synthetic other', mine: false },
    { id: 'my-message', author: 'Me', body: 'Synthetic own', mine: true }],
  draft: '', setDraft() {}, busy: false,
}) }));
vi.mock('../packages/browser/api', () => ({ api: adminApi, feedback: () => 'Request refused' }));

import { GroupChat as WebChat } from '../apps/web/features/GroupChat';
import { GroupChat as PhoneChat } from '../apps/mobile/features/GroupChat';
import { ReportedMessage } from '../apps/admin/features/reports/ReportedMessage';
import { Report } from '../packages/groups-ui/Report';

const props = { origin: 'https://synthetic.invalid', groupId: 'group', groupName: 'Synthetic circle',
  session: { identity: { userId: 'me' }, access: async () => 'synthetic-member-token' }, members: [], version: 0 };

function render(Component, input) {
  hooks.cursor = 0;
  const found = [];
  function visit(node) {
    for (const item of [node].flat(Infinity)) {
      if (!isValidElement(item)) continue;
      found.push(item); visit(item.props.children);
    }
  }
  visit(Component(input)); return found;
}
const flush = () => new Promise(resolve => setImmediate(resolve));
afterEach(() => {
  hooks.cleanups.forEach(cleanup => cleanup()); hooks.slots = []; hooks.cursor = 0; hooks.cleanups = [];
  vi.unstubAllGlobals(); vi.clearAllMocks();
});

it('preserves N1 report categories when reusing the authenticated report transport', async () => {
  const send = vi.fn().mockResolvedValue(Response.json({}, { status: 201 }));
  vi.stubGlobal('fetch', send);
  const input = { ...props, Button: 'Button', Field: 'Field', Line: 'Line',
    circle: { id: 'synthetic-circle', name: 'Synthetic circle' } };
  const press = label => render(Report, input).find(node => node.props.label === label).props.press();
  press('Report a problem');
  press('Report this circle');
  press('Unwanted messages or calls');
  render(Report, input).find(node => node.type === 'Field').props.change('Synthetic detail');
  press('Send report');
  await flush();
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({
    targetType: 'group', targetId: 'synthetic-circle',
    reason: 'Unwanted messages or calls: Synthetic detail',
  });
});

it.each([['web', WebChat], ['phone SDK simulation', PhoneChat]])('%s reports only another person\'s message with the shared authenticated transport', async (_name, Component) => {
  const send = vi.fn().mockRejectedValueOnce(Error('Synthetic lost response')).mockResolvedValueOnce(Response.json({}, { status: 201 }));
  vi.stubGlobal('fetch', send);
  let tree = render(Component, props);
  const reportButtons = tree.filter(node => (node.props['aria-label'] ?? node.props.accessibilityLabel)?.startsWith('Report message from'));
  expect(reportButtons).toHaveLength(1);
  const button = reportButtons[0];
  // Both platforms show one short word; the full sentence is only read aloud.
  expect(button.props.children).toBe('Report');
  if (Component === PhoneChat) {
    expect(button.type).toBe('NativeText');
    expect(Object.assign({}, ...button.props.style.filter(Boolean)).minHeight).toBeGreaterThanOrEqual(44);
  }
  (button.props.onClick ?? button.props.onPress)();
  tree = render(Component, props);
  const field = tree.find(node => node.props.maxLength === 1000);
  (field.props.onChangeText ?? (value => field.props.onChange({ target: { value } })))('Synthetic concern');
  for (let attempt = 0; attempt < 2; attempt++) {
    tree = render(Component, props);
    const submit = tree.find(node => node.props.children === 'Send report' || node.props.label === 'Send report');
    (submit.props.onClick ?? submit.props.press)(); await flush();
  }
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][1].headers['Idempotency-Key']).toBe(send.mock.calls[1][1].headers['Idempotency-Key']);
  expect(send.mock.calls[0][1]).toMatchObject({ credentials: 'omit', headers: { Authorization: 'Bearer synthetic-member-token' },
    body: JSON.stringify({ targetType: 'message', targetId: 'other-message', reason: 'Synthetic concern' }) });
});

it('admin preview is explicit, removal requires a reason and resolves the exact report through the existing route', async () => {
  const completed = vi.fn();
  const input = { reportId: 'synthetic-report', messageId: 'synthetic-message', completed };
  adminApi.mockResolvedValueOnce({ body: 'Synthetic reported text' }).mockResolvedValueOnce(undefined).mockResolvedValueOnce({ status: 'resolved' });
  let tree = render(ReportedMessage, input);
  expect(adminApi).not.toHaveBeenCalled();
  tree.find(node => node.props.children === 'Show message').props.onClick(); await flush();
  tree = render(ReportedMessage, input);
  expect(tree.find(node => node.type === 'blockquote').props.children).toBe('Synthetic reported text');
  tree.find(node => node.props.children === 'Remove message').props.onClick();
  tree = render(ReportedMessage, input);
  expect(tree.find(node => node.props.children === 'Confirm remove message').props.disabled).toBe(true);
  tree.find(node => node.type === 'textarea').props.onChange({ target: { value: 'Synthetic moderation reason' } });
  tree = render(ReportedMessage, input);
  tree.find(node => node.props.children === 'Confirm remove message').props.onClick(); await flush();
  expect(adminApi.mock.calls.map(call => call[0])).toEqual([
    '/admin/messages/synthetic-message/preview', '/admin/messages/synthetic-message/remove', '/admin/reports/synthetic-report/resolve',
  ]);
  expect(adminApi.mock.calls[2][2]).toEqual({ decision: 'resolved', reason: 'Synthetic moderation reason' });
  expect(completed).toHaveBeenCalledOnce();
});
