import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Trust a user-installed local CA only for loopback HTTPS in the debug variant. */
export async function configureDebugTrust(androidDirectory) {
  const debug = join(androidDirectory, 'app/src/debug');
  const manifest = join(debug, 'AndroidManifest.xml');
  const original = await readFile(manifest, 'utf8');
  if (!original.includes('<application')) throw Error('Generated Android debug manifest has no application element.');
  if (/android:networkSecurityConfig=/.test(original) &&
      !original.includes('android:networkSecurityConfig="@xml/circleup_debug_network_security"')) {
    throw Error('Review the existing debug network security configuration before replacing it.');
  }
  const updated = original.includes('android:networkSecurityConfig=') ? original
    : original.replace(/<application\b/, '<application android:networkSecurityConfig="@xml/circleup_debug_network_security"');
  const resources = join(debug, 'res/xml');
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, 'circleup_debug_network_security.xml'), `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <base-config cleartextTrafficPermitted="false">
    <trust-anchors><certificates src="system" /></trust-anchors>
  </base-config>
  <!-- Metro uses loopback HTTP; gateway-mode API validation still requires HTTPS. -->
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <trust-anchors><certificates src="system" /><certificates src="user" /></trust-anchors>
  </domain-config>
  <!-- Metro is HTTP over USB; this does not permit HTTP for the gateway-mode API. -->
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`);
  await writeFile(manifest, updated);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await configureDebugTrust(fileURLToPath(new URL('../apps/mobile/android/', import.meta.url)));
  console.log('Configured debug-only loopback CA trust; release sources were not changed.');
}
