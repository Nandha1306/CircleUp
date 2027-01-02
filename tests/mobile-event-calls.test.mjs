import React, { isValidElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
// Native map behavior has its own renderer tests; these tests exercise navigation.
vi.mock('../apps/mobile/GeographicMap', () => ({ GeographicMap: () => null }));
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0 }));
const ui = vi.hoisted(() => ({
  busy: false, denied: false, editing: false, starting: undefined,
  detail: { details: { title: 'Synthetic event', startsAt: '2030-01-01T12:00:00Z', timeZone: 'UTC', place: 'Synthetic place' }, rsvpCounts: { yes: 0, no: 0, maybe: 0 } },
  answers: [], confirmingCancel: false, confirmingNotify: false, startCall: vi.fn(),
}));
const media = vi.hoisted(() => ({ answer: vi.fn(), dispose: vi.fn(), refresh: vi.fn(), end: vi.fn(),
  state: { phase: 'in-call', participants: [], notice: '', busy: false } }));
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => hooks.slots[hooks.cursor++] ??= { value: initial };
  const mocked = { ...actual,
    useContext: context => context._currentValue,
    useState: initial => { const held = slot(initial); return [held.value, next => { held.value = next; }]; },
    useRef: initial => slot({ current: initial }).value,
    useMemo: (fn, deps) => {
      const held = slot({}).value;
      if (!held.deps || !held.deps.every((value, index) => Object.is(value, deps[index]))) { held.deps = deps; held.result = fn(); }
      return held.result;
    },
    useEffect: (fn, deps) => {
      const held = slot({}).value;
      if (held.deps?.every((value, index) => Object.is(value, deps[index]))) return;
      held.cleanup?.(); held.deps = deps; held.cleanup = fn();
    },
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  Text: 'Text', View: 'View', TextInput: 'TextInput', Pressable: 'Pressable', ImageBackground: 'ImageBackground',
  StyleSheet: { create: value => value },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  AppState: { addEventListener: () => ({ remove() {} }) },
}));
vi.mock('../apps/mobile/node_modules/expo-location', () => ({}));
vi.mock('../apps/mobile/MemberControls', () => ({ memberControls: { Button: 'NativeButton', Line: 'NativeLine' } }));
vi.mock('../packages/events-ui/screen', async original => ({ ...await original(), useEventScreen: () => ui }));
vi.mock('../apps/mobile/features/shell/phoneUi', async () => {
  const { createContext } = await import('react');
  return { colours: {}, Bubbles: 'Bubbles', Ring: 'Ring', Pill: 'Pill', Sheet: 'Sheet',
    PhoneShell: createContext({ setBar() {}, creating: false }) };
});
vi.mock('../packages/calls-ui/controller', () => ({ CallController: class {
  answer = media.answer; dispose = media.dispose; refresh = media.refresh; end = media.end;
  subscribe = () => () => {};
  getState = () => media.state;
} }));
vi.mock('../packages/calls-ui/useRinging', () => ({ useRinging: () => false }));
vi.mock('../apps/mobile/features/calls/native-room', () => ({ createNativeRoom: vi.fn() }));
vi.mock('../apps/mobile/features/calls/CallTile', () => ({ CallTile: 'CallTile' }));

import { GroupEvents } from '../apps/mobile/features/GroupEvents';
import { GroupCalls } from '../apps/mobile/features/calls/GroupCalls';
import { AnsweringCall } from '../apps/mobile/features/calls/answering';
import { PhoneCircleLayout } from '../apps/mobile/features/shell/PhoneCircleLayout';
const props = { groupId: 'circle', groupName: 'Synthetic circle', origin: '', members: [], version: 0,
  session: { identity: { userId: 'me' }, access: async () => 'synthetic-token' } };
function draw(Component, input) { hooks.cursor = 0; return Component(input); }
function nodes(tree) {
  const found = [];
  function visit(node) { for (const child of [node].flat(Infinity)) {
    if (isValidElement(child)) { found.push(child); visit(child.props.children); }
  } }
  visit(tree); return found;
}
afterEach(() => {
  hooks.slots.forEach(slot => slot.value?.cleanup?.()); hooks.slots = []; hooks.cursor = 0;
  AnsweringCall._currentValue = { joined() {} };
  ui.busy = false; ui.starting = undefined; ui.confirmingCancel = false; ui.confirmingNotify = false; delete ui.detail.cancelledAt; vi.clearAllMocks();
});
it('shows event cancellation in a native sheet', () => {
  ui.confirmingCancel = true;
  ui.detail.canManage = true;
  const sheet = nodes(draw(GroupEvents, props)).find(node => node.type === 'Sheet' && node.props.title === 'Cancel this event?');
  expect(sheet).toBeDefined();
  expect(nodes(sheet).some(node => node.props.label === 'Yes, cancel event')).toBe(true);
  delete ui.detail.canManage;
});
it.each(['audio', 'video'])('phone %s action forwards the accepted call to the existing circle navigation', mode => {
  const joinStarted = vi.fn(); AnsweringCall._currentValue = { joined() {}, joinStarted };
  ui.startCall.mockImplementation((selected, join) => join('synthetic-call'));
  const button = nodes(draw(GroupEvents, props)).find(node => node.props.label === 'Start ' + mode + ' call');
  expect(button.props.disabled).toBe(false); button.props.press();
  expect(ui.startCall).toHaveBeenCalledWith(mode, expect.any(Function));
  expect(joinStarted).toHaveBeenCalledExactlyOnceWith('circle', 'synthetic-call');
});
it('disables calls while busy, connecting/active or answering, and hides them on cancelled events', () => {
  const joinStarted = vi.fn();
  for (const state of [{ inCall: true }, { call: { groupId: 'circle', callId: 'call' } }, {}]) {
    ui.busy = !Object.keys(state).length;
    AnsweringCall._currentValue = { joined() {}, joinStarted, ...state };
    expect(nodes(draw(GroupEvents, props)).find(node => node.props.label === 'Start audio call').props.disabled).toBe(true);
  }
  ui.detail.cancelledAt = '2030-01-01T00:00:00Z';
  expect(nodes(draw(GroupEvents, props)).some(node => node.props.label === 'Start audio call')).toBe(false);
});
it('opens the actual PhoneCircleLayout Call panel for the accepted event call', () => {
  AnsweringCall._currentValue = { call: { groupId: 'circle', callId: 'call' }, joined() {} };
  const parts = { groups: [], active: { id: 'circle', name: 'Synthetic', status: 'active', memberCount: 2 },
    people: [], busy: false, open() {}, calls: React.createElement(TextMarker) };
  draw(PhoneCircleLayout, parts);
  const panel = nodes(draw(PhoneCircleLayout, parts)).find(node => node.props.children?.type === TextMarker);
  expect(panel.props.style.flat().some(style => style?.display === 'none')).toBe(false);
});
function TextMarker() { return null; }
it.each([undefined, true])('passes accepted call audioOnly=%s to the controller once and publishes active state', audioOnly => {
  const joined = vi.fn(), setInCall = vi.fn();
  AnsweringCall._currentValue = { call: { groupId: 'circle', callId: 'call', audioOnly }, joined, setInCall };
  draw(GroupCalls, props);
  const panel = draw(GroupCalls, props);
  panel.type(panel.props);
  expect(joined).toHaveBeenCalledOnce(); expect(media.answer).toHaveBeenCalledExactlyOnceWith('call', audioOnly);
  expect(setInCall).toHaveBeenCalledWith(true);
});
it('asks on the phone before ending a call for everyone', () => {
  const first = media.state;
  const inCall = id => ({ ...first, call: { id, mode: 'audio' } });
  media.state = inCall('c1');
  draw(GroupCalls, props);
  const panel = draw(GroupCalls, props);
  hooks.slots = [];
  // Draw twice, so that what the effects changed is on screen.
  const pill = label => {
    draw(panel.type, panel.props);
    return nodes(draw(panel.type, panel.props)).find(node => node.props.label === label)?.props;
  };

  pill('End for everyone').press();
  expect(media.end).not.toHaveBeenCalled();
  pill('Keep talking').press();
  expect(pill('End call')).toBeUndefined();

  pill('End for everyone').press();
  media.state = inCall('c2');
  expect(pill('End call')).toBeUndefined();

  pill('End for everyone').press();
  media.state = { ...inCall('c2'), phase: 'idle' };
  pill('End call');
  media.state = inCall('c2');
  expect(pill('End call')).toBeUndefined();

  pill('End for everyone').press();
  pill('End call').press();
  expect(media.end).toHaveBeenCalledOnce();
  media.state = first;
});

it.each([
  ['the form', { editing: true, validation: 'Enter a title.' }, 'Create event'],
  ['an open event', { error: 'Could not notify the circle.', canRetry: true }, 'Notify everyone'],
])('shows a problem of %s beside its button, once', (_name, state, button) => {
  const before = { ...ui };
  Object.assign(ui, { draft: {}, reminderOptions: [], reminderMinutes: [], canRetry: false, ...state });

  try {
    const found = nodes(draw(GroupEvents, props));
    const alerts = found.filter(node => node.props.accessibilityRole === 'alert');
    const at = label => found.findIndex(node => node.props.label === label);

    expect(alerts.map(node => node.props.children)).toEqual([state.validation ?? state.error]);
    // Only a line or two between the message and the button, not a whole screen.
    expect(at(button) - found.indexOf(alerts[0])).toBeGreaterThan(0);
    expect(at(button) - found.indexOf(alerts[0])).toBeLessThanOrEqual(2);
    expect(at('Try again') > 0).toBe(!!state.canRetry);
  } finally {
    Object.keys(ui).forEach(key => { delete ui[key]; });
    Object.assign(ui, before);
  }
});
