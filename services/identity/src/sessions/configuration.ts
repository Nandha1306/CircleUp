import { readFileSync } from 'node:fs';
import { importPKCS8, importSPKI } from 'jose';
import { AccessTokens } from './tokens.js';

/** Read explicit key files; do not silently replace signing keys on a server restart. */
export async function configuredTokens(): Promise<AccessTokens> {
  const privatePath = process.env.IDENTITY_JWT_PRIVATE_KEY_FILE;
  const publicPath = process.env.IDENTITY_JWT_PUBLIC_KEY_FILE;
  const issuer = process.env.IDENTITY_JWT_ISSUER;
  const audience = process.env.IDENTITY_JWT_AUDIENCE;
  const keyId = process.env.IDENTITY_JWT_KEY_ID;

  if (!privatePath || !publicPath || !issuer || !audience || !keyId) {
    throw new Error('Identity JWT configuration is incomplete');
  }

  const privateKey = await importPKCS8(readFileSync(privatePath, 'utf8'), 'ES256');
  const publicKey = await importSPKI(readFileSync(publicPath, 'utf8'), 'ES256');
  const tokens = new AccessTokens({ privateKey, publicKey, issuer, audience, keyId });

  // A startup round trip proves these files describe a matching key pair.
  await tokens.verify(
    await tokens.issue({
      accountId: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000002',
      email: 'startup-check@example.test',
    }),
  );

  return tokens;
}
