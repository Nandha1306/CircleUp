import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const { windowsCmake } = createRequire(import.meta.url)('../apps/mobile/plugins/windows-cmake.cjs');

it('selects the long-path-capable Windows toolchain without duplicating Gradle properties', () => {
  const existing = [{ type: 'property', key: 'org.gradle.jvmargs', value: '-Xmx2048m' }];
  const result = windowsCmake(existing, 'win32');
  expect(result).toEqual([...existing, { type: 'property', key: 'android.cmakeVersion', value: '3.31.6' }]);
  expect(existing).toHaveLength(1);
  expect(windowsCmake(result, 'win32')).toBe(result);
  expect(JSON.parse(readFileSync('apps/mobile/app.json', 'utf8')).expo.plugins).toContain('./plugins/windows-cmake.cjs');
});

it('preserves explicit project overrides and the default toolchain on other build hosts', () => {
  const override = [{ type: 'property', key: 'android.cmakeVersion', value: '4.1.2' }];
  expect(windowsCmake(override, 'win32')).toBe(override);
  const defaults = [{ type: 'comment', value: 'Existing comment' }];
  expect(windowsCmake(defaults, 'linux')).toBe(defaults);
  expect(windowsCmake(defaults, 'darwin')).toBe(defaults);
});
