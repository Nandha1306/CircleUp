import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { S3PrivateObjects } from '../services/media/src/s3-objects.js';

type Stage = 'configuration' | 'readiness' | 'create' | 'retry' | 'read' | 'delete' | 'absence';

function safeFailure(stage: Stage, error: unknown) {
  const metadata = error && typeof error === 'object' && '$metadata' in error
    ? error.$metadata as { httpStatusCode?: unknown; requestId?: unknown }
    : undefined;
  const status = typeof metadata?.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined;
  const requestId = typeof metadata?.requestId === 'string' && /^[A-Za-z0-9+/=_-]{1,128}$/.test(metadata.requestId)
    ? metadata.requestId : undefined;
  return { stage, ...(status === undefined ? {} : { status }), ...(requestId ? { requestId } : {}) };
}

// Storage-only. Every mutation is confined to a freshly generated synthetic key.
export async function runStagingProbe() {
  if (process.env.MEDIA_S3_STAGING_PROBE !== '1') throw new Error('Probe requires explicit opt-in');
  const endpoint = process.env.MEDIA_S3_ENDPOINT;
  const bucket = process.env.MEDIA_S3_BUCKET;
  const region = process.env.AWS_REGION;
  let secureEndpoint = false;
  try { secureEndpoint = !!endpoint && new URL(endpoint).protocol === 'https:'; }
  catch { /* Do not expose malformed URL inputs. */ }
  if (!endpoint || !bucket || !region || !secureEndpoint) {
    throw new Error('Probe requires HTTPS endpoint, bucket and region');
  }
  const objects = new S3PrivateObjects({ endpoint, bucket, region });
  const key = `private/groups/${randomUUID()}/photos/${randomUUID()}/original`;
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aX8AAAAASUVORK5CYII=', 'base64');
  let stage: Stage = 'readiness';
  let mayExist = false;
  try {
    await objects.ready();
    stage = 'create';
    mayExist = true;
    await objects.put(key, bytes);
    stage = 'retry';
    await objects.put(key, bytes);
    stage = 'read';
    const stored = await objects.read(key);
    if (!stored?.equals(bytes)) throw new Error('Synthetic object mismatch');
    stage = 'delete';
    await objects.remove(key);
    stage = 'absence';
    if (await objects.read(key) !== undefined) throw new Error('Synthetic object still visible');
    mayExist = false;
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, ...safeFailure(stage, error) };
  } finally {
    // A failed or lost PUT response may still have created the object.
    if (mayExist) {
      try { await objects.remove(key); }
      catch { console.error(JSON.stringify({ stage: 'cleanup', ok: false })); }
    }
    objects.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStagingProbe().then(result => {
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  }).catch(() => {
    console.error(JSON.stringify({ stage: 'configuration', ok: false }));
    process.exitCode = 1;
  });
}
