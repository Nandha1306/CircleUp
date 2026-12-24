import { MemberError, uuid, type Actor } from './server.js';

export interface PolicyScope { type: 'global' | 'region' | 'organization'; id?: string }
export interface PolicyGrant extends PolicyScope { domain: 'identity' | 'groups' | 'location' | 'media' | 'calls' | 'expenses' }
export interface AdminActor extends Actor { grants: PolicyGrant[] }

/** Accept only provisioned policy scopes, never caller-chosen role strings. */
export function validGrant(value: unknown): value is PolicyGrant {
  if (!value || typeof value !== 'object') return false;
  const grant = value as PolicyGrant;
  return ['identity', 'groups', 'location', 'media', 'calls', 'expenses'].includes(grant.domain) &&
    Object.keys(grant).every(key => ['domain', 'type', 'id'].includes(key)) && (
      grant.type === 'global' && grant.id === undefined ||
      grant.type === 'region' && /^[A-Z]{2}$/.test(grant.id ?? '') ||
      grant.type === 'organization' && uuid.test(grant.id ?? '')
    );
}

export function permits(actor: AdminActor, domain: string, scope: PolicyScope): boolean {
  return actor.grants.some(grant => grant.domain === domain && (
    grant.type === 'global' || grant.type === scope.type && grant.id?.toLowerCase() === scope.id?.toLowerCase()
  ));
}

export class PublicAdminVerifier {
  constructor(private readonly config: { publicKey: CryptoKey; issuer: string; audience: string; keyId: string }) {}

  async verify(token: string): Promise<AdminActor> {
    try {
      const { jwtVerify } = await import('jose');
      const { payload, protectedHeader } = await jwtVerify(token, this.config.publicKey, {
        algorithms: ['ES256'], typ: 'admin+jwt', issuer: this.config.issuer,
        audience: this.config.audience + ':admin',
        requiredClaims: ['sub', 'sid', 'iat', 'exp', 'jti', 'grants', 'amr'],
      });
      if (protectedHeader.kid !== this.config.keyId || typeof payload.sub !== 'string' || !uuid.test(payload.sub) ||
          typeof payload.sid !== 'string' || !uuid.test(payload.sid) || typeof payload.iat !== 'number' ||
          typeof payload.exp !== 'number' || payload.exp <= payload.iat || payload.exp - payload.iat > 300 ||
          payload.iat > Date.now() / 1000 || !Array.isArray(payload.amr) ||
          !payload.amr.includes('otp') || !payload.amr.includes('totp') ||
          !Array.isArray(payload.grants) || !payload.grants.length || payload.grants.length > 32 ||
          !payload.grants.every(validGrant)) throw new Error('Invalid admin claims');
      return { userId: payload.sub, sessionId: payload.sid, expiresAt: payload.exp * 1000, grants: payload.grants };
    } catch { throw new MemberError(403, 'ADMIN_REQUIRED'); }
  }
}
