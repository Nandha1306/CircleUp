import { Agent } from 'node:https';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  assertPrivateKey,
  contentHash,
  imageType,
  uploadBodyLimit,
  type PrivateObjects,
} from './objects.js';
import { MediaError } from './errors.js';

export interface S3ObjectsOptions {
  endpoint: string;
  bucket: string;
  region: string;
  ca?: Buffer;
}

// Credentials come from the SDK's standard environment/workload provider chain.
// No ACL/public URL/presigned upload is created; DevOps must keep the bucket
// private and grant only this service's required object permissions.
export class S3PrivateObjects implements PrivateObjects {
  readonly client: S3Client;
  constructor(private options: S3ObjectsOptions) {
    let endpoint: URL;

    try {
      endpoint = new URL(options.endpoint);
    } catch {
      throw new Error('Invalid object storage endpoint configuration');
    }

    const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';

    if (
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      (endpoint.protocol !== 'https:' &&
        !(
          local &&
          endpoint.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
        ))
    ) {
      throw new Error(
        'Object storage requires a trusted HTTPS endpoint; loopback HTTP is local-test only',
      );
    }

    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket))
      throw new Error('Invalid private bucket name');

    this.client = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      forcePathStyle: true,
      maxAttempts: 2,
      requestHandler: {
        connectionTimeout: 2000,
        requestTimeout: 5000,
        httpsAgent: new Agent({
          ...(options.ca ? { ca: options.ca } : {}),
          rejectUnauthorized: true,
        }),
      },
    });
  }

  /** Check that the private bucket can be reached. */
  async ready() {
    // Do not silently create a bucket or change its access policy at startup.
    await this.client.send(new HeadBucketCommand({ Bucket: this.options.bucket }), {
      abortSignal: AbortSignal.timeout(5000),
    });
  }

  /** Read one private file, or return nothing when it does not exist. */
  async read(key: string) {
    assertPrivateKey(key);
    let result;

    try {
      result = await this.client.send(
        new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
        { abortSignal: AbortSignal.timeout(5000) },
      );
    } catch (error) {
      if (status(error) === 404) return undefined;
      throw error;
    }

    const body = result.Body;
    if (!body) throw new Error('Missing private object body');
    // Bound the streamed response even when a provider omits/lies about length.
    const chunks: Buffer[] = [];
    let size = 0;

    try {
      for await (const chunk of body as AsyncIterable<Uint8Array>) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > uploadBodyLimit) throw new Error('Stored original exceeds transport limit');
        chunks.push(bytes);
      }

      if (!size) throw new Error('Stored original is empty');
      return Buffer.concat(chunks, size);
    } finally {
      if ('destroy' in body && typeof body.destroy === 'function') body.destroy();
    }
  }

  /** Save a file once. An identical repeat succeeds, but different bytes are refused. */
  async put(key: string, bytes: Buffer) {
    assertPrivateKey(key);
    if (!bytes.length || bytes.length > uploadBodyLimit)
      throw new MediaError(413, 'IMAGE_TOO_LARGE', 'Upload exceeds transport limit');

    try {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.options.bucket,
          Key: key,
          Body: bytes,
          ContentLength: bytes.length,
          ContentType: imageType(bytes) ?? 'application/octet-stream',
          IfNoneMatch: '*',
        }),
        { abortSignal: AbortSignal.timeout(5000) },
      );
    } catch (error) {
      // Lost responses can leave an object even though the DB has not committed.
      // A conditional create plus a bounded checksum comparison makes retry safe.
      if (status(error) !== 412 && status(error) !== 409) throw error;
      const existing = await this.read(key);
      if (!existing || contentHash(existing) !== contentHash(bytes))
        throw new MediaError(409, 'UPLOAD_MISMATCH', 'A different original already exists');
    }
  }

  /** Delete one private file. */
  async remove(key: string) {
    assertPrivateKey(key);

    await this.client.send(new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }), {
      abortSignal: AbortSignal.timeout(5000),
    });
  }

  close() {
    this.client.destroy();
  }
}

/** Read the HTTP status from a storage error. */
function status(error: unknown): number | undefined {
  if (error && typeof error === 'object' && '$metadata' in error) {
    return (error.$metadata as { httpStatusCode?: number }).httpStatusCode;
  }
}
