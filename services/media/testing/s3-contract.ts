import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { S3PrivateObjects } from '../src/s3-objects.js';
import { uploadBodyLimit } from '../src/objects.js';

// A wire-contract fixture, not a deployed S3 server or IAM/privacy proof. The
// actual AWS SDK serializes requests and validates TLS against this local peer.
// The optional S3 Compose profile verifies a real provider independently.
/** Test the S3 adapter against a small fake HTTPS server. */
export async function verifyS3AdapterTransport(root: string) {
  const files = new Map<string, Buffer>();

  const server = createServer(
    {
      key: readFileSync(root + '/objects/key.pem'),
      cert: readFileSync(root + '/objects/cert.pem')
    },
    async (request, reply) => {
      // SDK operation markers such as ?x-id=GetObject are not part of a key.
      const path = new URL(request.url!, 'https://localhost').pathname;

      /** Reply with an S3-style XML error. */
      const error = (status: number, code: string) => {
        reply.writeHead(status, { 'content-type': 'application/xml' });
        reply.end(`<Error><Code>${code}</Code></Error>`);
      };

      if (
        request.method === 'HEAD' &&
        ['/private-test', '/private-test/'].includes(path)
      ) {
        reply.writeHead(200);
        reply.end();
        return;
      }

      if (!path.startsWith('/private-test/private/')) return error(404, 'NoSuchBucket');

      if (request.method === 'PUT') {
        if (request.headers['if-none-match'] !== '*') return error(400, 'InvalidRequest');
        if (files.has(path)) return error(412, 'PreconditionFailed');
        const chunks: Buffer[] = [];

        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const raw = Buffer.concat(chunks);

        // The SDK's default checksum middleware uses AWS chunk framing around
        // the object bytes. Unwrap transport framing in this fixture; do not
        // disable the SDK's integrity defaults merely to simplify a mock peer.
        const bytes = request.headers['content-encoding']?.includes('aws-chunked')
          ? unframe(raw)
          : raw;

        files.set(path, bytes);
        reply.writeHead(200, { etag: '"fixture"' });
        reply.end();

        return;
      }

      if (request.method === 'GET') {
        const bytes = files.get(path);

        if (!bytes) return error(404, 'NoSuchKey');

        reply.writeHead(200, {
          'content-length': bytes.length,
          'content-type': 'image/jpeg'
        });

        reply.end(bytes);

        return;
      }

      if (request.method === 'DELETE') {
        files.delete(path);
        reply.writeHead(204);
        reply.end();

        return;
      }

      return error(400, 'InvalidRequest');
    }
  );

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ca = readFileSync(root + '/ca/cert.pem');

  const objects = new S3PrivateObjects({
    endpoint,
    bucket: 'private-test',
    region: 'us-east-1',
    ca
  });

  const untrusted = new S3PrivateObjects({
    endpoint,
    bucket: 'private-test',
    region: 'us-east-1'
  });

  const key = `private/groups/${randomUUID()}/photos/${randomUUID()}/original`;
  const bytes = Buffer.from('ffd8ff010203', 'hex');
  let stage = 'bucket readiness';

  try {
    await objects.ready();
    stage = 'immutable write and replay';
    await objects.put(key, bytes);
    await objects.put(key, bytes);
    assert.deepEqual(await objects.read(key), bytes);

    await assert.rejects(
      objects.put(key, Buffer.from('ffd8ff999999', 'hex')),
      (error: unknown) =>
        !!error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'UPLOAD_MISMATCH'
    );

    await assert.rejects(objects.put('../escape', bytes), /Invalid private object key/);
    stage = 'untrusted TLS rejection';
    await assert.rejects(untrusted.ready());
    stage = 'bounded read';
    files.set('/private-test/' + key, Buffer.alloc(uploadBodyLimit + 1));
    await assert.rejects(objects.read(key), /exceeds transport limit/);
    await objects.remove(key);
    await objects.remove(key);
    assert.equal(await objects.read(key), undefined);
  } catch (error) {
    throw new Error(
      `S3 wire fixture failed at ${stage}: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`
    );
  } finally {
    objects.close();
    untrusted.close();

    await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()))
    ;
  }
}

/** Remove the AWS chunk framing and return the plain file bytes. */
function unframe(raw: Buffer) {
  const chunks: Buffer[] = [];
  let offset = 0;

  while (offset < raw.length) {
    const end = raw.indexOf('\r\n', offset);

    if (end < 0) throw new Error('Incomplete fixture chunk header');
    const size = Number.parseInt(raw.toString('ascii', offset, end).split(';')[0], 16);

    if (!Number.isSafeInteger(size) || size < 0 || end + 2 + size > raw.length) {
      throw new Error('Invalid fixture chunk length');
    }

    if (!size) return Buffer.concat(chunks);
    chunks.push(raw.subarray(end + 2, end + 2 + size));
    offset = end + 2 + size + 2;
  }

  throw new Error('Missing fixture terminal chunk');
}
