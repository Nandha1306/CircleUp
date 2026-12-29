import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { valkeyTlsOptions } from '../packages/events/valkey-tls.js';

const file = fileURLToPath(import.meta.url);

test('passes the client identity and keeps server verification on', () => {
  const options = valkeyTlsOptions('rediss:', 'valkey', {
    caFile: file,
    certFile: file,
    keyFile: file,
  });

  expect(options).toMatchObject({ servername: 'valkey', rejectUnauthorized: true });
  expect(options?.ca).toBeDefined();
  expect(options?.cert).toBeDefined();
  expect(options?.key).toBeDefined();
});

test('uses a custom CA without requiring a client identity', () => {
  const options = valkeyTlsOptions('rediss:', 'valkey', { caFile: file });

  expect(options).toMatchObject({ servername: 'valkey', rejectUnauthorized: true });
  expect(options?.ca).toBeDefined();
  expect(options?.cert).toBeUndefined();
  expect(options?.key).toBeUndefined();
});

test('rejects half an identity, or an identity without TLS', () => {
  expect(() => valkeyTlsOptions('rediss:', 'valkey', { certFile: file })).toThrow('together');
  expect(() => valkeyTlsOptions('rediss:', 'valkey', { keyFile: file })).toThrow('together');
  expect(() => valkeyTlsOptions('redis:', 'valkey', { certFile: file, keyFile: file })).toThrow('TLS');
  expect(valkeyTlsOptions('redis:', 'localhost', {})).toBeUndefined();
});
