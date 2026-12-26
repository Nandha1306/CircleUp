import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { configureDebugTrust } from '../scripts/android-debug-trust.mjs';

it('limits local CA trust to debug loopback hosts and preserves release/main sources', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cu-android-debug-'));
  try {
    for (const variant of ['debug', 'main', 'release']) {
      await mkdir(join(root, 'app/src', variant), { recursive: true });
      await writeFile(join(root, 'app/src', variant, 'AndroidManifest.xml'), '<manifest><application android:usesCleartextTraffic="true" /></manifest>');
    }
    await configureDebugTrust(root);
    await configureDebugTrust(root);
    const manifest = await readFile(join(root, 'app/src/debug/AndroidManifest.xml'), 'utf8');
    expect(manifest.match(/android:networkSecurityConfig/g)).toHaveLength(1);
    const xml = await readFile(join(root, 'app/src/debug/res/xml/circleup_debug_network_security.xml'), 'utf8');
    expect(xml).toContain('<base-config cleartextTrafficPermitted="false">');
    expect(xml).not.toContain('<debug-overrides>');
    expect(xml.match(/src="user"/g)).toHaveLength(1);
    expect(xml).toContain('<domain includeSubdomains="false">localhost</domain>');
    expect(xml).toContain('<domain includeSubdomains="false">127.0.0.1</domain>');
    for (const variant of ['main', 'release']) {
      expect(await readFile(join(root, 'app/src', variant, 'AndroidManifest.xml'), 'utf8'))
        .toBe('<manifest><application android:usesCleartextTraffic="true" /></manifest>');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses to replace an unrelated debug network-security configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cu-android-debug-'));
  try {
    await mkdir(join(root, 'app/src/debug'), { recursive: true });
    await writeFile(join(root, 'app/src/debug/AndroidManifest.xml'), '<manifest><application android:networkSecurityConfig="@xml/existing" /></manifest>');
    await expect(configureDebugTrust(root)).rejects.toThrow('Review the existing');
  } finally { await rm(root, { recursive: true, force: true }); }
});
