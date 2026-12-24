import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { S3PrivateObjects } from '../services/media/src/s3-objects.js';

const roleKey = 'fixture-role-access-id';
const roleToken = 'invented-fixture-session-token';
const roleSecret = 'invented-fixture-secret-not-a-real-key';

it('uses workload role credentials for private S3 operations and fails closed on denial', async () => {
  const saved = { ...process.env };
  const directory = await mkdtemp(join(tmpdir(), 'circleup-s3-role-'));
  const files = new Map<string, Buffer>();
  const requests: { method?: string; path: string; signed: boolean; conditional: boolean; clean: boolean; version: boolean }[] = [];
  let denyHead = false;
  let denyRead = false;
  let denyRole = false;
  let roleRequests = 0;
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
  });
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, 'http://127.0.0.1');
    const fail = (status: number, code: string) => {
      res.writeHead(status, { 'content-type': 'application/xml' });
      res.end(`<Error><Code>${code}</Code></Error>`);
    };
    if (url.pathname === '/credentials') {
      roleRequests++;
      if (denyRole) { res.writeHead(403); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        AccessKeyId: roleKey, SecretAccessKey: roleSecret, Token: roleToken,
        Expiration: new Date(Date.now() + 3600_000).toISOString(),
      }));
      return;
    }
    const auth = req.headers.authorization ?? '';
    requests.push({
      method: req.method,
      path: url.pathname,
      signed: auth.includes(`Credential=${roleKey}/`) && auth.includes('/ap-south-1/s3/aws4_request') &&
        req.headers['x-amz-security-token'] === roleToken,
      conditional: req.headers['if-none-match'] === '*',
      clean: !Object.keys(req.headers).some(h => h === 'x-amz-acl' || h.startsWith('x-amz-server-side-encryption')),
      version: url.searchParams.has('versionId'),
    });
    if (req.method === 'HEAD' && /^\/circleup-media-123\/?$/.test(url.pathname)) {
      if (denyHead) return fail(403, 'AccessDenied');
      res.writeHead(200); res.end(); return;
    }
    if (!url.pathname.startsWith('/circleup-media-123/private/groups/')) return fail(404, 'NoSuchBucket');
    if (req.method === 'PUT') {
      if (req.headers['if-none-match'] !== '*') return fail(400, 'InvalidRequest');
      if (files.has(url.pathname)) return fail(412, 'PreconditionFailed');
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks);
      files.set(url.pathname, req.headers['content-encoding']?.includes('aws-chunked') ? unframe(raw) : raw);
      res.writeHead(200, { etag: '"fixture"' }); res.end(); return;
    }
    if (req.method === 'GET') {
      if (denyRead) return fail(403, 'AccessDenied');
      const bytes = files.get(url.pathname);
      if (!bytes) return fail(404, 'NoSuchKey');
      res.writeHead(200, { 'content-length': bytes.length }); res.end(bytes); return;
    }
    if (req.method === 'DELETE') {
      files.delete(url.pathname);
      res.writeHead(204, { 'x-amz-delete-marker': 'true' }); res.end(); return;
    }
    return fail(400, 'InvalidRequest');
  }
  let objects: S3PrivateObjects | undefined;
  let denied: S3PrivateObjects | undefined;
  try {
    // Remove host credentials and alternate providers before constructing the SDK.
    for (const name of Object.keys(process.env)) {
      if (name.startsWith('AWS_')) delete process.env[name];
    }
    await writeFile(join(directory, 'config'), '');
    await writeFile(join(directory, 'credentials'), '');
    Object.assign(process.env, {
      NODE_ENV: 'test', CIRCLEUP_LOCAL: '1', AWS_REGION: 'ap-south-1',
      AWS_CONFIG_FILE: join(directory, 'config'),
      AWS_SHARED_CREDENTIALS_FILE: join(directory, 'credentials'),
      AWS_EC2_METADATA_DISABLED: 'true',
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI = endpoint + '/credentials';
    const options = { endpoint, bucket: 'circleup-media-123', region: 'ap-south-1' };
    objects = new S3PrivateObjects(options);
    const key = `private/groups/${randomUUID()}/photos/${randomUUID()}/original`;
    const bytes = Buffer.from('ffd8ff010203', 'hex');
    await objects.ready();
    await objects.put(key, bytes);
    await objects.put(key, bytes);
    expect(await objects.read(key)).toEqual(bytes);
    await expect(objects.put(key, Buffer.from('ffd8ff040506', 'hex'))).rejects.toMatchObject({ code: 'UPLOAD_MISMATCH' });
    denyRead = true;
    await expect(objects.read(key)).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
    denyRead = false;
    await objects.remove(key);
    expect(await objects.read(key)).toBeUndefined();
    await objects.remove(key);
    denyHead = true;
    await expect(objects.ready()).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
    denyHead = false;
    denyRole = true;
    denied = new S3PrivateObjects(options);
    const before = requests.length;
    await expect(denied.ready()).rejects.toBeDefined();
    expect(requests.length).toBe(before);
    expect(roleRequests).toBeGreaterThan(0);
    // Assert only booleans so a failing assertion never prints authorization headers.
    expect(requests.every(r => r.signed && r.clean && !r.version)).toBe(true);
    expect(requests.filter(r => r.method === 'PUT').every(r => r.conditional)).toBe(true);
    expect(requests.filter(r => r.method === 'PUT').length).toBe(3);
    expect(requests.filter(r => r.method !== 'HEAD').every(r => r.path === '/circleup-media-123/' + key)).toBe(true);
  } finally {
    objects?.close(); denied?.close();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
    const target = resolve(directory);
    if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('circleup-s3-role-')) {
      throw new Error('Unexpected fixture directory');
    }
    await rm(target, { recursive: true, force: true });
  }
}, 30_000);

function unframe(raw: Buffer) {
  const chunks: Buffer[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const end = raw.indexOf('\r\n', offset);
    if (end < 0) throw new Error('Incomplete fixture chunk');
    const size = Number.parseInt(raw.toString('ascii', offset, end).split(';')[0], 16);
    if (!Number.isSafeInteger(size) || size < 0 || end + 2 + size > raw.length) throw new Error('Invalid fixture chunk');
    if (!size) return Buffer.concat(chunks);
    chunks.push(raw.subarray(end + 2, end + 2 + size));
    offset = end + 2 + size + 2;
  }
  throw new Error('Missing fixture terminal chunk');
}
