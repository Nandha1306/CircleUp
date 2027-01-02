import { isValidElement } from 'react';
import { expect, it, vi } from 'vitest';

vi.mock('react', async importOriginal => {
  const actual = await importOriginal();
  const mock = { ...actual, useState: initial => [initial, () => {}] };
  return { ...mock, default: mock };
});
vi.mock('../apps/mobile/node_modules/react-native', () => ({
  Image: 'Image', Text: 'Text', View: 'View', StyleSheet: { create: styles => styles },
}));
vi.mock('../apps/mobile/node_modules/expo-image-picker', () => ({ launchImageLibraryAsync: vi.fn() }));
vi.mock('../apps/mobile/MemberControls', () => ({ memberControls: { Button: 'Button' } }));
import { PhotoDraft } from '../apps/mobile/features/ChatPhoto';

function button(node, label) {
  if (!isValidElement(node)) return undefined;
  if (node.type === 'Button' && node.props.label === label) return node.props;
  for (const child of [node.props.children].flat(Infinity)) {
    const found = button(child, label);
    if (found) return found;
  }
}

it('allows cancellation during upload or checking and locks removal during message posting', () => {
  const remove = vi.fn();
  const photo = { chosen: { name: 'photo.jpg', uri: 'file://photo' }, status: '', problem: '', remove };
  expect(button(PhotoDraft({ photo }), 'Remove photo').disabled).toBe(false);
  for (const status of ['Uploading photo… 60%', 'Checking photo…']) {
    const tree = PhotoDraft({ photo: { ...photo, status }, disabled: true });
    const cancel = button(tree, 'Cancel photo upload');
    expect(cancel.disabled).toBe(false);
    cancel.press();
    expect(button(tree, 'Remove photo')).toBeUndefined();
  }
  expect(remove).toHaveBeenCalledTimes(2);
  const posting = PhotoDraft({ photo, disabled: true });
  expect(button(posting, 'Remove photo').disabled).toBe(true);
  expect(button(posting, 'Cancel photo upload')).toBeUndefined();
  expect(button(PhotoDraft({ photo: { ...photo, chosen: undefined }, disabled: true }), 'Add photo').disabled).toBe(true);
});
