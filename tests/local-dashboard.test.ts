import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { Secret, TOTP } from 'otpauth';
import { FakeOtpMailbox } from '../services/identity/src/otp-delivery';
import { localDashboard } from '../scripts/local/dashboard';

afterEach(() => vi.unstubAllEnvs());

it('keeps developer email/MFA tools loopback-only, uncached and unavailable to cross-site requests', async () => {
  vi.stubEnv('CIRCLEUP_LOCAL', '1');
  const mailbox = new FakeOtpMailbox();
  await mailbox.send({ deliveryId: 'demo-id', recipient: 'demo@example.test', code: '123456', expiresAt: Date.now() + 60_000 });
  const server = await localDashboard({ port: 0, memberPort: 25173, adminPort: 25174, instance: 'fixture', mailbox,
    authenticator: new TOTP({ secret: new Secret({ size: 20 }) }), accounts: [], workerStatus: () => 'running' });
  const port = (server.address() as AddressInfo).port;
  const base = 'http://127.0.0.1:' + port;
  try {
    const html = await (await fetch(base)).text();
    expect(html).toContain('http://localhost:25173');
    expect(html).toContain('http://localhost:25174');
    const local = await fetch(base + '/api/mailbox?email=demo%40example.test');
    expect(local.headers.get('cache-control')).toBe('no-store');
    expect(await local.json()).toEqual([{ code: '123456' }]);
    expect((await fetch(base + '/api/status', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    const foreignHost = await new Promise<number>((resolve, reject) => {
      const call = request(base + '/api/status', { headers: { Host: 'attacker.test:' + port } }, response => {
        response.resume(); resolve(response.statusCode!);
      });
      call.once('error', reject); call.end();
    });
    expect(foreignHost).toBe(403);
    expect((await fetch(base + '/api/status', { method: 'POST' })).status).toBe(403);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
