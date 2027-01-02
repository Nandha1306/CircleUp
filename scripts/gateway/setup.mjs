import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, delimiter, join, resolve } from 'node:path';

// Read explicit ports so removing a service cannot shift its peers' addresses.
const inventory = JSON.parse(readFileSync('packages/service-inventory.json', 'utf8'));
export const services = Object.keys(inventory);
const serviceByPort = new Map(Object.entries(inventory).map(([name, port]) => [port, name]));
// Generated keys and route configuration live under the ignored .tmp directory.
export const output = resolve('.tmp/gateway');
const openssl = process.env.OPENSSL_BIN || (process.platform === 'win32'
  ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl');

// Pass OpenSSL arguments directly without constructing a shell command.
// The PATH prefix also helps Git for Windows find its adjacent runtime files.
function run(...args) {
  execFileSync(openssl, args, { stdio: 'pipe',
    env: { ...process.env, PATH: dirname(openssl) + delimiter + process.env.PATH } });
}

// Reuse a valid certificate, or issue a new leaf certificate with the local CA.
// extensions selects the permitted TLS role and the DNS names the leaf covers.
function certificate(name, extensions) {
  const dir = join(output, name);
  mkdirSync(dir, { recursive: true });
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  if (existsSync(cert) && existsSync(key)) {
    // Refuse certificates signed by a different CA or expiring within one day.
    run('verify', '-CAfile', join(output, 'ca/cert.pem'), cert);
    run('x509', '-checkend', '86400', '-noout', '-in', cert);
    chmodSync(key, 0o644);
    return;
  }
  writeFileSync(join(dir, 'extensions.cnf'), extensions);
  // A CSR carries the public key and identity. Signing it creates the leaf cert.
  run('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', key,
    '-out', join(dir, 'request.csr'), '-subj', '/CN=' + name);
  run('x509', '-req', '-in', join(dir, 'request.csr'), '-CA', join(output, 'ca/cert.pem'),
    '-CAkey', join(output, 'ca/key.pem'), '-CAcreateserial', '-days', '30',
    '-extfile', join(dir, 'extensions.cnf'), '-out', cert);
  writeFileSync(join(dir, 'ca.pem'), readFileSync(join(output, 'ca/cert.pem')));
  // The generated parent directory is private. Read-only bind mounts must be
  // readable by the non-root Node user even when the host UID differs.
  chmodSync(key, 0o644);
}

// The root CA signs development certificates. Its private key stays on the host.
mkdirSync(join(output, 'ca'), { recursive: true });
chmodSync(output, 0o700);
if (!existsSync(join(output, 'ca/cert.pem'))) {
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '90',
    '-keyout', join(output, 'ca/key.pem'), '-out', join(output, 'ca/cert.pem'),
    '-subj', '/CN=CircleUp local development CA',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
}
// Clients verify the localhost edge certificate. The gateway uses a different
// clientAuth certificate when each backend asks it to prove its identity.
certificate('edge', 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
certificate('gateway', 'extendedKeyUsage=clientAuth\n');
for (const name of services) {
  // Compose DNS resolves these names. SANs let TLS verify the resolved identity.
  certificate(name, 'subjectAltName=DNS:' + name + '\nextendedKeyUsage=serverAuth\n');
}
const pem = (name, file) => readFileSync(join(output, name, file), 'utf8');
const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
const routes = [];
// Generate exact method/path rules from the contract to avoid a second manual
// route list. Preserve /v1 and translate OpenAPI {groupId} to APISIX :groupId.
for (const [path, methods] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    const port = operation['x-upstream-port'];
    if (!serviceByPort.has(port)) {
      if ([8108, 8110, 8111].includes(port)) continue; // Unbuilt Stage B remains separate.
      throw new Error('Unknown Stage A upstream port: ' + port);
    }
    const uri = '/v1' + path.replace(/\{(\w+)\}/g, ':$1');
    const httpMethod = method.toUpperCase();
    const isOtpRequest = httpMethod === 'POST' && uri === '/v1/auth/otp/request';
    routes.push({
      id: operation.operationId,
      uri,
      methods: [httpMethod],
      upstream_id: serviceByPort.get(port),
      enable_websocket: operation.operationId === 'connectRealtime',
      priority: 10,
      ...(isOtpRequest
        ? {
            // Limit code requests per address without locking out shared networks.
            plugins: {
              'limit-count': {
                count: 30,
                time_window: 600,
                key: 'remote_addr',
                rejected_code: 429,
              },
            },
          }
        : {}),
    });
  }
}
// A route selects an upstream pool. Each pool currently contains one container.
// config.yaml enables certificate-chain verification and hostname/SNI checks.
const upstreams = services.map(name => ({
  id: name, type: 'roundrobin', scheme: 'https', pass_host: 'node',
  nodes: { [name + ':' + inventory[name]]: 1 },
  timeout: { connect: 3, send: 15, read: name === 'realtime' ? 120 : 30 },
  retries: 0, // Let the application control retries of mutations and idempotency.
  tls: { client_cert: pem('gateway', 'cert.pem'), client_key: pem('gateway', 'key.pem') },
}));
// Apply transport policy to every route. Forward the bearer token so the owning
// service can authenticate it, while removing untrusted identity shortcuts.
const globalRules = [{
  id: 'edge-policy',
  plugins: {
    'request-id': { include_in_response: true },
    'limit-req': { rate: 100, burst: 100, key: 'remote_addr', rejected_code: 429 },
    'proxy-rewrite': { headers: { remove: ['X-User-Id', 'X-User-Roles', 'X-Organization-Id'] } },
    'response-rewrite': { headers: { set: { 'X-Content-Type-Options': 'nosniff' } } },
  },
}];
// JSON is valid YAML here. APISIX's file provider requires the final #END marker.
// The file embeds private keys, so it must remain in the ignored output folder.
writeFileSync(join(output, 'apisix.yaml'), JSON.stringify({
  routes, upstreams, global_rules: globalRules,
  ssls: [{ id: 'local-edge', snis: ['localhost'], cert: pem('edge', 'cert.pem'),
    key: pem('edge', 'key.pem') }],
}, null, 2) + '\n#END\n');
console.log('Generated', routes.length, 'Stage A routes and', services.length, 'private mTLS upstreams.');
// Tests overlay only backend builds and environment settings. Compose retains
// the TLS mounts and networking from the first compose.yaml file.
writeFileSync(join(output, 'test-compose.json'), JSON.stringify({
  services: Object.fromEntries(services.map(name => [name, {
    build: { context: '..', dockerfile: 'gateway/fixture.Dockerfile' },
    environment: { SERVICE_NAME: name, SERVICE_PORT: String(inventory[name]) },
  }])),
}, null, 2));
