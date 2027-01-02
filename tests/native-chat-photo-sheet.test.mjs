import { isValidElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ slots: [], cursor: 0, chat: undefined }));
vi.mock('react', async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => state.slots[state.cursor++] ??= { value: initial };
  return { ...actual,
    useState: initial => {
      const held = slot(initial);
      return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; }];
    },
    useRef: initial => slot({ current: initial }).value,
    useEffect: (effect, deps) => {
      const held = slot({});
      if (!held.deps?.every((value, index) => Object.is(value, deps[index]))) {
        held.deps = deps;
        effect();
      }
    },
  };
});
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  ScrollView: 'ScrollView', Text: 'Text', TextInput: 'TextInput', View: 'View',
  StyleSheet: { create: styles => styles },
}));
vi.mock('../packages/chat-ui/useChat', () => ({ maxMessageLength: 2000, useChat: () => state.chat }));
vi.mock('../packages/chat-ui/useMessageReport', () => ({ useMessageReport: () => ({}) }));
vi.mock('../apps/mobile/features/useChatShown', () => ({ useChatShown: () => true }));
vi.mock('../apps/mobile/features/ChatPhoto', () => ({ ChatPhoto: 'ChatPhoto', PhotoDraft: 'PhotoDraft' }));
vi.mock('../apps/mobile/MemberControls', () => ({ memberControls: { Button: 'Button', Line: 'Line' } }));
vi.mock('../apps/mobile/features/shell/phoneUi', () => ({ Sheet: 'Sheet', StateView: 'StateView' }));
import { GroupChat } from '../apps/mobile/features/GroupChat';

/** Find an element in the native screen without loading the native runtime. */
function find(node, type, predicate = () => true) {
  if (!isValidElement(node)) return undefined;
  if (node.type === type && predicate(node.props)) return node;
  for (const child of [node.props.children].flat(Infinity)) {
    const match = find(child, type, predicate);
    if (match) return match;
  }
}

function draw() {
  state.cursor = 0;
  return GroupChat({ groupId: 'circle', groupName: 'Circle' });
}
function press(label) {
  const button = find(draw(), 'Button', props => props.label === label);
  expect(button).toBeDefined();
  button.props.press();
}

afterEach(() => { state.slots = []; });

it('keeps the caption and selection across dismiss, failure and retry', () => {
  const send = vi.fn(() => { state.chat.busy = true; });
  state.chat = {
    messages: [], draft: 'Kayaks at Baga', busy: false, error: '', send,
    photo: { chosen: { name: 'kayaks.jpg' }, problem: '', status: '' },
    setDraft: value => { state.chat.draft = value; },
  };
  press('Send a photo');
  let tree = draw();
  expect(find(tree, 'Sheet')).toBeDefined();
  expect(find(tree, 'TextInput', p => p.accessibilityLabel === 'Message')).toBeUndefined();
  find(tree, 'TextInput', p => p.accessibilityLabel === 'Photo caption').props.onChangeText('Kayaks');
  find(tree, 'Sheet').props.onClose();
  draw();
  tree = draw();
  expect(find(tree, 'Sheet')).toBeUndefined();
  expect(find(tree, 'TextInput', p => p.accessibilityLabel === 'Message').props.value).toBe('Kayaks');
  expect(send).not.toHaveBeenCalled();
  press('Review photo');
  expect(find(draw(), 'PhotoDraft').props.photo.chosen.name).toBe('kayaks.jpg');
  press('Send photo');
  tree = draw();
  expect(find(tree, 'PhotoDraft').props.disabled).toBe(true);
  expect(find(tree, 'Button', p => p.label === 'Send photo').props.disabled).toBe(true);
  find(tree, 'Sheet').props.onClose();
  expect(find(draw(), 'Sheet')).toBeUndefined();
  press('Review photo');
  state.chat.busy = false;
  state.chat.photo.problem = 'Upload failed';
  tree = draw();
  expect(find(tree, 'Sheet')).toBeDefined();
  expect(find(tree, 'TextInput', p => p.accessibilityLabel === 'Photo caption').props.value).toBe('Kayaks');
  press('Close');
  expect(find(draw(), 'Text', p => p.children === 'Upload failed')).toBeDefined();
  press('Review photo');
  press('Retry sending photo');
  draw();
  state.chat.busy = false;
  state.chat.photo.chosen = undefined;
  draw();
  tree = draw();
  expect(find(tree, 'Sheet')).toBeUndefined();
  expect(send).toHaveBeenCalledTimes(2);
});
