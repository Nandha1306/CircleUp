import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { connect } from 'node:tls';
import { execFileSync } from 'node:child_process';

// Trust this workstation's CA explicitly. Keep Node's TLS verification enabled.
const ca = readFileSync('.tmp/gateway/ca/cert.pem');
const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
const inventory = JSON.parse(readFileSync('packages/service-inventory.json', 'utf8'));
const names = new Map(Object.entries(inventory).map(([name, port]) => [port, name]));

// Make an HTTPS request and collect its status, headers and body for assertions.
// Synthetic identity headers exercise the gateway's header removal policy.
function call(path, method = 'GET', body, trustedCa = ca) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: 'localhost',
        port: 18443,
        path,
        method,
        ca: trustedCa,
        headers: {
          'X-User-Id': 'forged',
          'X-User-Roles': 'admin',
          'X-Organization-Id': 'forged',
          Authorization: 'Bearer test-only',
        },
      },
      response => {
        let data = '';

        response.on('data', chunk => {
          data += chunk;
        });

        response.on('end', () =>
          resolve({ status: response.statusCode, headers: response.headers, data }),
        );
      },
    );

    req.setTimeout(5000, () => req.destroy(new Error('Gateway request timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

// Compose depends_on orders startup but does not guarantee readiness. Retry the
// TLS connection while APISIX starts; later assertions check the actual routes.
let reachable = false;

for (let attempt = 0; attempt < 60; attempt++) {
  try {
    await call('/does-not-exist');
    reachable = true;
    break;
  } catch {
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

assert.ok(reachable, 'Gateway must start with trusted HTTPS');
// The fixtures echo the selected service, URL and received bytes. This checks
// actual routing, including overlapping Groups/Location/Media URL prefixes.
let count = 0;
let otpRequests = 0;

for (const [path, methods] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    if (!names.has(operation['x-upstream-port']) || operation.operationId === 'connectRealtime')
      continue;
    const url = '/v1' + path.replace(/\{\w+\}/g, '00000000-0000-4000-8000-000000000003');
    const httpMethod = method.toUpperCase();

    const result = await call(
      url,
      httpMethod,
      method === 'put' ? 'photo-bytes' : undefined,
    );

    assert.equal(result.status, 200, operation.operationId + ': ' + result.data);
    const data = JSON.parse(result.data);
    assert.equal(data.service, names.get(operation['x-upstream-port']), operation.operationId);
    assert.equal(data.path, url);
    assert.equal(data.headers['x-user-id'], undefined);
    assert.equal(data.headers['x-user-roles'], undefined);
    assert.equal(data.headers['x-organization-id'], undefined);
    assert.equal(data.headers.authorization, 'Bearer test-only');
    assert.ok(result.headers['x-request-id']);
    if (method === 'put') assert.equal(data.bytes, 11);
    if (httpMethod === 'POST' && url === '/v1/auth/otp/request') otpRequests++;
    count++;
  }
}

// The route loop already sent one OTP request, so fill up to 30 and check #31 gets 429.
assert.equal(otpRequests, 1);

for (let i = otpRequests; i < 30; i++) {
  assert.equal((await call('/v1/auth/otp/request', 'POST')).status, 200);
}

assert.equal((await call('/v1/auth/otp/request', 'POST')).status, 429);
// Other routes are not affected by the OTP per-address counter.
assert.equal((await call('/v1/groups', 'GET')).status, 200);

// Private probe paths, admin APIs and unknown paths have no public route.
assert.equal((await call('/healthz')).status, 404);
assert.equal((await call('/apisix/admin/routes')).status, 404);
assert.equal((await call('/does-not-exist')).status, 404);
assert.equal((await call('/v1/admin/rules')).status, 404);
// An HTTPS client that does not trust our development CA must reject the edge.
await assert.rejects(call('/v1/groups', 'GET', undefined, []));

// Probe Groups from a peer container with the trusted CA but no client
// certificate. Gateway route successes above establish that Groups is reachable.
// A completed response here would mean the private mTLS boundary was bypassed.
execFileSync(
  'docker',
  [
    'compose',
    '-f',
    'gateway/compose.yaml',
    '-f',
    '.tmp/gateway/test-compose.json',
    'exec',
    '-T',
    'identity',
    'node',
    '--input-type=module',
    '-e',
    `
    import https from 'node:https';
    import { readFileSync } from 'node:fs';
    const request = https.get('https://groups:8102/healthz', {
      ca: readFileSync('/run/tls/ca.pem')
    }, response => {
      response.resume();
      console.error('Backend accepted a caller without a client certificate');
      process.exitCode = 1;
    });
    request.setTimeout(5000, () => request.destroy(new Error('Unexpected timeout')));
    request.on('error', error => {
      if (!/certificate required|socket hang up/i.test(error.message)) {
        console.error(error);
        process.exitCode = 1;
      }
    });
  `,
  ],
  { stdio: 'inherit' },
);

// Send a real HTTP upgrade over TLS and check the fixture's WebSocket message.
// Ticket authentication and group authorization need separate Realtime tests.
await new Promise((resolve, reject) => {
  // Raw TLS sockets need an explicit SNI name to select APISIX's edge certificate.
  const socket = connect({ host: 'localhost', servername: 'localhost', port: 18443, ca }, () => {
    socket.write(
      'GET /v1/realtime/socket HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
    );
  });

  let data = '';
  socket.setTimeout(5000, () => socket.destroy(new Error('WebSocket timeout')));

  socket.on('data', chunk => {
    data += chunk.toString();
  });

  socket.on('error', reject);

  socket.on('end', () => {
    try {
      assert.match(data, /101 Switching Protocols/);
      assert.match(data, /gateway-websocket-ok/);
      resolve();
    } catch (error) {
      reject(error);
    }
  });
});

console.log(
  count,
  'REST routes, upload bytes, header isolation, edge TLS, backend mTLS rejection and WebSocket forwarding passed.',
);
