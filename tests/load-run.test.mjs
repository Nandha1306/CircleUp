import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { runLoad } from '../scripts/load/run.mjs';

it('measures distinct users, failures and percentiles without returning credentials', async () => {
  const seen = new Set();
  const server = createServer((request, response) => {
    seen.add(request.headers.authorization);
    response.writeHead(request.headers.authorization === 'Bearer token-b' ? 429 : 200);
    response.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  try {
    const report = await runLoad({
      baseUrl: 'http://127.0.0.1:' + server.address().port,
      credentials: [{ userId: 'a', token: 'token-a' }, { userId: 'b', token: 'token-b' }],
      path: '/v1/test', tiers: [2], rounds: 3,
    });

    expect(seen.size).toBe(2);
    expect(report.results[0]).toMatchObject({ requests: 6, errors: 3, statuses: { 200: 3, 429: 3 } });
    expect(report.results[0].p95Ms).toBeGreaterThanOrEqual(report.results[0].p50Ms);
    expect(JSON.stringify(report)).not.toContain('token-a');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

it('rejects remote targets and duplicate users', async () => {
  const options = { credentials: [{ userId: 'a', token: 'token' }], path: '/v1/test', tiers: [1] };
  await expect(runLoad({ ...options, baseUrl: 'https://example.com' })).rejects.toThrow('local app');
  await expect(runLoad({
    ...options, baseUrl: 'http://localhost:1', credentials: [options.credentials[0], options.credentials[0]],
  })).rejects.toThrow('distinct');
});
