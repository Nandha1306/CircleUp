import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { AccessTokens } from '../../services/identity/src/sessions/tokens.js';

/** Create synthetic, non-persistent signing keys for one test configuration. */
export async function testTokens(now: () => number = Date.now, overrides = {}) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const privateKey = await globalThis.crypto.subtle.importKey(
    'pkcs8', pair.privateKey.export({ format: 'der', type: 'pkcs8' }),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'],
  );
  const publicKey = await globalThis.crypto.subtle.importKey(
    'spki', pair.publicKey.export({ format: 'der', type: 'spki' }),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'],
  );
  const configuration = {
    privateKey, publicKey, issuer: 'circleup-test', audience: 'circleup-api',
    keyId: randomUUID(), now, ...overrides,
  };

  return { tokens: new AccessTokens(configuration), configuration };
}

export { localCertificates as testCertificates } from '../../scripts/local/certificates';
