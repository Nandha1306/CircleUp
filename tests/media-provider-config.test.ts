import { afterEach, expect, it, vi } from 'vitest';
import { S3PrivateObjects } from '../services/media/src/s3-objects.js';
import { ValkeyEvents } from '../services/media/src/outbox.js';

afterEach(() => vi.unstubAllEnvs());

it('refuses plaintext storage/queue in production even if the local flag is accidentally set', () => {
  vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('CIRCLEUP_LOCAL', '1');
  expect(() => new S3PrivateObjects({ endpoint: 'http://localhost:19000', bucket: 'private-test', region: 'us-east-1' })).toThrow('trusted HTTPS');
  expect(() => new ValkeyEvents('redis://localhost:16379')).toThrow('requires TLS');
});

it('replaces malformed provider URL errors before Node can log their credential-bearing input property', () => {
  expect(() => new S3PrivateObjects({ endpoint: 'https://test:fixture-secret@localhost:invalid', bucket: 'private-test', region: 'us-east-1' }))
    .toThrow('Invalid object storage endpoint configuration');
  expect(() => new ValkeyEvents('rediss://test:fixture-secret@localhost:invalid')).toThrow('Invalid Valkey endpoint configuration');
});
