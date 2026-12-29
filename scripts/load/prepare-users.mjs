import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const [, , baseUrl, dashboardUrl, outputFile] = process.argv;
if (!baseUrl || !dashboardUrl || !outputFile) {
  throw Error('Usage: node scripts/load/prepare-users.mjs APP_URL LOCAL_DASHBOARD_URL OUTPUT_JSON');
}
for (const address of [baseUrl, dashboardUrl]) {
  const url = new URL(address);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw Error('Fixture accounts may be created only in the local app');
  }
}

const run = randomUUID().slice(0, 8);
const credentials = [];

async function auth(path, body) {
  const response = await fetch(new URL('/v1/auth/' + path, baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-CircleUp-Client': 'mobile' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw Error('Load fixture sign-in refused with HTTP ' + response.status);

  return response.json();
}

for (let index = 0; index < 200; index++) {
  const email = `load.${run}.${index}@example.test`;
  await auth('otp/request', { email });
  const response = await fetch(new URL('/api/mailbox?email=' + encodeURIComponent(email), dashboardUrl), {
    signal: AbortSignal.timeout(15_000),
  });
  const code = (await response.json()).at(-1)?.code;
  if (!code) throw Error('The local fixture mailbox has no verification code');
  const session = await auth('otp/verify', {
    email, code,
    profile: {
      displayName: 'Load fixture ' + index, dateOfBirth: '2000-01-01', region: 'IN', consentVersion: 'v1',
    },
  });
  const userId = JSON.parse(Buffer.from(session.accessToken.split('.')[1], 'base64url').toString('utf8')).sub;
  credentials.push({ userId, token: session.accessToken });
  await writeFile(outputFile, JSON.stringify(credentials), { mode: 0o600 });
  if ((index + 1) % 50 === 0) console.log('Prepared distinct local users: ' + (index + 1));
}
