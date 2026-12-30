import { afterEach, expect, it, vi } from 'vitest';
const hooks = vi.hoisted(() => ({ slots: [], cursor: 0 }));
const linking = vi.hoisted(() => ({ initial: undefined, receive: undefined, remove: vi.fn() }));
const reactMock = vi.hoisted(() => async importOriginal => {
  const actual = await importOriginal();
  const slot = initial => hooks.slots[hooks.cursor++] ??= { value: initial };
  const mocked = { ...actual,
    useState: initial => { const held = slot(initial); return [held.value, next => { held.value = next; }]; },
    useCallback: fn => fn,
    useEffect: (fn, deps) => {
      const held = slot({}).value;
      if (held.deps) return;
      held.deps = deps; held.cleanup = fn();
    },
  };
  return { ...mocked, default: mocked };
});
vi.mock('react', reactMock);
vi.mock('../apps/mobile/node_modules/react', reactMock);
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  Pressable: 'Pressable', StyleSheet: { create: value => value }, Text: 'Text', View: 'View', Linking: {
    getInitialURL: () => Promise.resolve(linking.initial),
    addEventListener: (_kind, listener) => { linking.receive = listener; return { remove: linking.remove }; },
  },
}));
import { InvitationLinkNotice, useInvitationLink } from '../apps/mobile/features/links/InvitationLink';
const token = 'a'.repeat(64);
function draw() { hooks.cursor = 0; return useInvitationLink(); }
afterEach(() => {
  hooks.slots.forEach(slot => slot.value?.cleanup?.()); hooks.slots = []; hooks.cursor = 0;
  linking.initial = undefined; linking.receive = undefined; vi.unstubAllEnvs(); vi.clearAllMocks();
});
it('keeps a cold HTTPS invitation in memory for sign-in, then clears it explicitly', async () => {
  vi.stubEnv('EXPO_PUBLIC_CIRCLEUP_INVITE_HOST', 'circleup.example');
  linking.initial = 'https://circleup.example/join#' + token;
  draw(); await Promise.resolve();
  expect(draw().pending?.token).toBe(token);
  draw().clear(); expect(draw().pending).toBeUndefined();
});
it('accepts warm custom and HTTPS URLs but refuses a different host', () => {
  vi.stubEnv('EXPO_PUBLIC_CIRCLEUP_INVITE_HOST', 'circleup.example'); draw();
  linking.receive({ url: 'circleup://join#g_' + token });
  expect(draw().pending?.token).toBe('g_' + token);
  linking.receive({ url: 'https://circleup.example/join#' + token });
  expect(draw().pending?.token).toBe(token);
  linking.receive({ url: 'https://evil.example/join#' + token });
  expect(draw().pending).toBeUndefined(); expect(draw().invalid).toBe(true);
});
it('ignores a cold URL that resolves after unmount and removes the warm listener', async () => {
  linking.initial = 'circleup://join#' + token; draw();
  hooks.slots.forEach(slot => slot.value?.cleanup?.()); await Promise.resolve();
  expect(draw().pending).toBeUndefined(); expect(linking.remove).toHaveBeenCalled();
});
it('announces an invalid invitation and dismisses it from its button', () => {
  const dismiss = vi.fn();
  expect(InvitationLinkNotice({ invalid: false, dismiss })).toBeNull();
  const [alert, pill] = InvitationLinkNotice({ invalid: true, dismiss }).props.children;
  expect(alert.props).toMatchObject({
    accessibilityRole: 'alert', children: 'This invitation link is invalid.',
  });
  const button = pill.type(pill.props);
  expect(button.props.accessibilityLabel).toBe('Dismiss invalid invitation');
  button.props.onPress();
  expect(dismiss).toHaveBeenCalledOnce();
});
