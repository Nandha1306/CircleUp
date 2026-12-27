import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Route actual service listeners through an isolated APISIX container with verified mTLS. */
export function localGateway(
  urls: Record<string, string>,
  tls: string,
  client: { cert: Buffer; key: Buffer },
  port?: number,
) {
  // A clean checkout has no ignored scratch directory yet.
  mkdirSync(resolve('.tmp'), { recursive: true });
  const directory = mkdtempSync(resolve('.tmp/local-gateway-'));
  const container = 'circleup-local-gateway-' + randomUUID();
  const docker = (...args: string[]) => execFileSync('docker', args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000,
  }).trim();
  const inventory = JSON.parse(readFileSync('packages/service-inventory.json', 'utf8')) as Record<string, number>;
  const services = new Map(Object.entries(inventory).map(([service, port]) => [port, service]));
  const spec = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8'));
  const routes = [];
  for (const [path, operations] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(operations as Record<string, { 'x-upstream-port': number; operationId: string }>)) {
      const service = services.get(operation['x-upstream-port']);
      if (service && urls[service]) routes.push({ id: operation.operationId,
        uri: '/v1' + path.replace(/\{(\w+)\}/g, ':$1'), methods: [method.toUpperCase()],
        upstream_id: service, enable_websocket: service === 'realtime' });
    }
  }
  writeFileSync(join(directory, 'apisix.yaml'), JSON.stringify({
    routes,
    upstreams: Object.entries(urls).map(([id, url]) => ({ id, type: 'roundrobin', scheme: 'https',
      pass_host: 'rewrite', upstream_host: 'localhost', nodes: { ['host.docker.internal:' + new URL(url).port]: 1 },
      tls: { client_cert: client.cert.toString(), client_key: client.key.toString() } })),
    ssls: [{ id: 'edge', snis: ['localhost'], cert: readFileSync(join(tls, 'cert.pem'), 'utf8'),
      key: readFileSync(join(tls, 'key.pem'), 'utf8') }],
  }) + '\n#END\n');
  docker('run', '--detach', '--name', container,
    '--label', 'circleup.local.directory=' + resolve('.'), '--publish', `127.0.0.1:${port ?? ''}:9443`,
    '--add-host', 'host.docker.internal:host-gateway',
    '--mount', `type=bind,source=${resolve('gateway/config.yaml')},target=/usr/local/apisix/conf/config.yaml,readonly`,
    '--mount', `type=bind,source=${join(directory, 'apisix.yaml')},target=/usr/local/apisix/conf/apisix.yaml,readonly`,
    '--mount', `type=bind,source=${join(tls, 'ca.pem')},target=/run/tls/ca.pem,readonly`,
    'apache/apisix:3.14.1-debian');
  try {
    return { container, origin: 'https://localhost:' + docker('port', container, '9443/tcp').split(':').at(-1),
      close() { docker('rm', '--force', container); } };
  } catch (error) { docker('rm', '--force', container); throw error; }
}
