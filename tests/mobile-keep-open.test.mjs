import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const { keepOpen } = createRequire(import.meta.url)('../apps/mobile/plugins/keep-open.cjs');

it('keeps the phone app open when the text size changes', () => {
  expect(keepOpen('keyboard|uiMode|density'))
    .toBe('keyboard|uiMode|density|fontScale|fontWeightAdjustment|locale|layoutDirection');
  expect(keepOpen(keepOpen('uiMode'))).toBe(keepOpen('uiMode'));
  expect(JSON.parse(readFileSync('apps/mobile/app.json', 'utf8')).expo.plugins).toContain('./plugins/keep-open.cjs');
});
