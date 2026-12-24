# 07 · NA-A02 sessions: learn the code and its logic

[Previous: Durable registration](06-durable-registration.md) · [Course index](README.md) · [Next: Private eligibility](08-join-eligibility.md)

**Study goal:** Explain signing/verification, rotation, replay, logout and cookies. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


The local implementation now creates real signed access tokens, durable refresh families and logout. This replaces the NA-A01 response fixture in configured demo startup. Email delivery remains a fake mailbox and production rollout is not claimed. Read [lesson 00](00-reading-typescript.md) for recurring syntax, [lesson 06](06-durable-registration.md) for registration and [lesson 08](08-join-eligibility.md) for the private eligibility RPC.

## First understand the flow

```text
OTP verify → registration transaction → account lookup/creation
           → SessionService.create(account, transaction writer)
           → sign access JWT + save family/digest → consume OTP → COMMIT
           → route selects web cookies or mobile JSON

Refresh → validate client context → lock family → reject/rotate/revoke
        → COMMIT → return credentials or generic 401

Logout → verify JWT + active stored family → persist revocation → clear web cookies
```

An account is the person. A session family is one login. A refresh generation is one credential issued during that login. Example: account A has device families S and T; S rotates R1 to R2. Reusing R1 revokes S and R2, while T stays active. Access tokens contain identifiers and verified contact, not DOB, age or an admin role.

All code excerpts below are extracted from current source. Comments explain intent; the paragraphs explain syntax, value flow and failure behavior. Read one method at a time and predict its output before reading the next caller.

## sessions/types.ts

Start here: distinguish a person, one login family and one refresh generation.

[Open source](../../../services/identity/src/sessions/types.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
// Type-only imports describe data; they do not run registration code or query PostgreSQL.
import type { SessionResponse, VerifiedAccount } from '../registration/types.js';

/** One login family; email is joined from accounts when reading, rather than copied into sessions. */
export interface SessionRecord {
  // Identifies this login, while accountId identifies the person across multiple logins.
  id: string;
  accountId: string;
  email: string;
  // Absolute family deadline: refreshing does not move it forward.
  expiresAt: Date;
  // null means no revocation has been recorded; expiry must still be checked separately.
  revokedAt: Date | null;
}

/** One refresh generation; multiple used/current generations can belong to the same login. */
export interface RefreshRecord {
  // Database lookup uses this digest, never the usable plaintext credential.
  digest: string;
  sessionId: string;
  expiresAt: Date;
  // null means unused; a recorded timestamp allows later reuse to be detected.
  usedAt: Date | null;
}

/** Minimal write capability passed from registration's already-open transaction. */
export interface SessionWriter {
  /** Persist the family and first generation atomically on the caller's connection. */
  createSession(session: SessionRecord, refresh: RefreshRecord): Promise<void>;
}

/** Internal issuance result: mobile may receive refreshToken; browser transport removes it from JSON. */
export interface SessionCredentials extends SessionResponse {
  refreshToken: string;
}

/** Identity extracted from a verified token; this shape contains neither DOB nor admin authority. */
export interface AccessIdentity {
  accountId: string;
  sessionId: string;
  email: string;
}

/** Application operations available to HTTP handlers; interfaces themselves perform no runtime checks. */
export interface SessionOperations {
  /** Confirm the session schema is available. */
  ready(): Promise<void>;
  /** Create a login inside registration's transaction. */
  create(account: VerifiedAccount, writer: SessionWriter): Promise<SessionCredentials>;
  /** Replace an unused refresh credential or persist revocation after replay. */
  refresh(token: string, requestId?: string): Promise<SessionCredentials>;
  /** Verify the access token and confirm its stored login remains active. */
  authenticate(token: string): Promise<AccessIdentity>;
  /** Revoke the login identified by the supplied access token. */
  logout(token: string, requestId?: string): Promise<void>;
}
```

`SessionRecord.id` identifies one login; `accountId` identifies the person. `email` is joined from accounts when read. `expiresAt` is an absolute deadline and `revokedAt` is a timestamp or null. `RefreshRecord.digest` is the protected lookup value; `sessionId` connects generations to their login; `usedAt` records consumption. Null means no timestamp recorded, not automatically valid.

`SessionWriter` exposes the one write needed inside registration. `SessionCredentials extends SessionResponse` requires a refresh token for issuance. `AccessIdentity` is the verified account/session/contact shape. `SessionOperations` describes callable behavior and asynchronous results. `Promise<void>` means completion without a useful returned value. Interfaces run no SQL and perform no checks themselves.

## sessions/tokens.ts

Language: a class groups configuration and methods. Library behavior: jose signs/verifies JWTs. Project rules: issuer/audience, member claims and lifetime are explicit.

[Open source](../../../services/identity/src/sessions/tokens.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
import { randomUUID } from 'node:crypto';

import { SignJWT, jwtVerify } from 'jose';

import type { CryptoKey } from 'jose';

import type { AccessIdentity } from './types.js';

/** Trusted server configuration, not values accepted from an incoming JWT. */
export interface TokenConfiguration {
  // The private key signs and stays secret; consumers can receive the public verification key.
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  // Issuer identifies who issued the token; audience identifies its intended consumers.
  issuer: string;
  audience: string;
  keyId: string;
  lifetimeSeconds?: number;
  // Optional injected clock returns epoch milliseconds for deterministic tests.
  now?: () => number;
}
```

Private/public keys are Web Crypto key objects. The private key stays secret; the public key may be distributed to verifiers. Issuer names the trusted issuing service; audience names intended consumers; keyId is the configured label. Optional lifetimeSeconds defaults to 900. Optional now is an injected function returning epoch milliseconds, allowing tests to control time. A UUID is the account/session identifier format.

### constructor

```ts
/** Keep signing policy explicit; callers cannot choose an algorithm from token input. */
  constructor(private readonly configuration: TokenConfiguration) {
    this.lifetimeSeconds = configuration.lifetimeSeconds ?? 900;
    this.now = configuration.now ?? Date.now;

    if (!configuration.issuer || !configuration.audience || !configuration.keyId ||
      !Number.isSafeInteger(this.lifetimeSeconds) || this.lifetimeSeconds <= 0) {
      throw new Error('Invalid access-token configuration');
    }
  }
```

`private readonly configuration` remembers the argument as an instance field; readonly prevents reassignment through TypeScript. `??` supplies defaults only for null/undefined. 900 seconds is 15 minutes. Missing labels or an invalid lifetime throw before accepting login work. `Date.now` is passed as a function, not called during assignment.

### issue

```ts
/** Issue a member access token containing verified contact and session ID, never DOB or age. */
  async issue(identity: AccessIdentity): Promise<string> {
    // JWT NumericDate claims use seconds; Date.now supplies milliseconds.
    const issuedAt = Math.floor(this.now() / 1000);

    // sid identifies the login family; sub below identifies the account.
    return new SignJWT({
      sid: identity.sessionId,
      email: identity.email,
      email_verified: true,
    })
      // The library signs this header too: algorithm, token purpose and configured key label.
      .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid: this.configuration.keyId })
      .setIssuer(this.configuration.issuer)
      .setAudience(this.configuration.audience)
      .setSubject(identity.accountId)
      // jti gives this individual access token its own identifier; it is not the family ID.
      .setJti(randomUUID())
      .setIssuedAt(issuedAt)
      .setExpirationTime(issuedAt + this.lifetimeSeconds)
      .sign(this.configuration.privateKey);
  }
```

1. Call the trusted clock and divide milliseconds by 1000. Math.floor produces whole seconds for JWT time claims.
2. sid identifies the login family. email/email_verified convey verified email, not phone or admin permission.
3. Set ES256 and at+jwt explicitly. kid labels the selected configured key; the token does not select arbitrary verifier configuration.
4. Set issuer, audience and sub (the account ID). jti identifies this individual access token, while sid identifies its login.
5. Record issued-at and expiration, then await the established library signing operation. DOB and calculated age are deliberately absent. Returning a Promise does not send an HTTP response.

### verify

```ts
/** Verify signature, purpose and trusted claims before exposing an identity to application code. */
  async verify(token: string): Promise<AccessIdentity> {
    // Await library verification before trusting payload fields; decoding alone is insufficient.
    const { payload, protectedHeader } = await jwtVerify(token, this.configuration.publicKey, {
      algorithms: ['ES256'],
      typ: 'at+jwt',
      issuer: this.configuration.issuer,
      audience: this.configuration.audience,
      requiredClaims: ['sub', 'sid', 'email', 'email_verified', 'iat', 'exp', 'jti'],
      currentDate: new Date(this.now()),
      clockTolerance: 0,
    });

    // Presence checks above do not establish every field's type or our business meaning.
    if (protectedHeader.kid !== this.configuration.keyId ||
      typeof payload.sub !== 'string' || !payload.sub ||
      typeof payload.sid !== 'string' || !payload.sid ||
      !uuid.test(payload.sub) || !uuid.test(payload.sid) ||
      typeof payload.email !== 'string' || !payload.email ||
      payload.email_verified !== true ||
      typeof payload.jti !== 'string' || !payload.jti ||
      typeof payload.iat !== 'number' || typeof payload.exp !== 'number' ||
      payload.iat > Math.floor(this.now() / 1000) || payload.exp <= payload.iat) {
      throw new Error('Invalid access-token claims');
    }

    // Return only the fields application code needs; active-session lookup happens in the service.
    return {
      accountId: payload.sub,
      sessionId: payload.sid,
      email: payload.email,
    };
  }
```

1. Await jwtVerify with the configured public key. Decoding a payload would only read data; it would not establish validity.
2. Restrict algorithm, purpose, issuer and audience. Require the named claims and check expiration against the injected current date with zero clock tolerance.
3. Apply project field-type/UUID/email-verification checks after library verification. A present field is not necessarily the right type. The OR conditions reject if any check fails; short-circuit evaluation prevents accessing a property as a UUID before checking it is text.
4. Return only accountId, sessionId and email. The session service still checks database revocation. These checks are implementation validation, not a custom cryptographic algorithm.

## sessions/configuration.ts

Configuration is loaded once at startup. Existing keys are reused across restarts; silently changing them would invalidate outstanding access credentials.

[Open source](../../../services/identity/src/sessions/configuration.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
import { readFileSync } from 'node:fs';

import { importPKCS8, importSPKI } from 'jose';

import { AccessTokens } from './tokens.js';
```

Imports bring in runtime tools or type descriptions. `import type` disappears at compilation. Interfaces describe required fields; they do not create data, validate HTTP JSON or create database tables. See lesson 00 for syntax.

### configuredTokens

```ts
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
  await tokens.verify(await tokens.issue({
    accountId: '00000000-0000-4000-8000-000000000001',
    sessionId: '00000000-0000-4000-8000-000000000002',
    email: 'startup-check@example.test',
  }));
  return tokens;
}
```

Read required file paths and public policy labels from environment variables. A missing value throws before serving a request. readFileSync reads PEM text; importPKCS8/importSPKI ask jose to interpret the standard key formats for ES256. Construct the provider, issue a short startup-check token and verify it using the configured public key. This functional round trip detects a mismatched pair without logging keys or the token. The synthetic startup identity is not persisted as an account or session.

## sessions/repository.ts

Storage layer: SQL and transaction lifecycle belong here. SessionService decides when these operations should run.

[Open source](../../../services/identity/src/sessions/repository.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
// Pool shares connections; PoolClient is one reserved connection used for a transaction.
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { enqueueRevocation } from '../events/repository.js';
import type { RefreshRecord, SessionRecord, SessionWriter } from './types.js';

interface LockedRefresh {
  session: SessionRecord;
  refresh: RefreshRecord;
}
```

Imports bring in runtime tools or type descriptions. `import type` disappears at compilation. Interfaces describe required fields; they do not create data, validate HTTP JSON or create database tables. See lesson 00 for syntax.

### constructor

```ts
/** Reuse a reserved connection so registration and session writes commit together. */
  constructor(private readonly client: PoolClient) { }
```

Remember the supplied pool/connection. A pool manages reusable connections; a PoolClient is one reserved connection. The setup line opens no transaction by itself. SessionQueries receives a PoolClient; SessionRepository receives the shared Pool.

### createSession

```ts
/** Insert one login family and its initial protected refresh generation. */
  async createSession(session: SessionRecord, refresh: RefreshRecord): Promise<void> {
    // $1/$2/$3 receive values from the separate array, keeping values out of SQL text.
    await this.client.query(
      'INSERT INTO identity.sessions(id,account_id,expires_at) VALUES($1,$2,$3)',
      [session.id, session.accountId, session.expiresAt],
    );
    // Await the second insert: a failure must propagate to the surrounding rollback.
    await this.addRefresh(refresh);
  }
```

Insert one family using $1/$2/$3 parameters, then await addRefresh on the same reserved connection. The separate parameter array keeps values out of SQL syntax. If either insert fails, the owner of the surrounding transaction rolls both back. email in the in-memory session record is not copied into this table.

### addRefresh

```ts
/** Store only the digest, retaining used generations until their family expires. */
  async addRefresh(refresh: RefreshRecord): Promise<void> {
    await this.client.query(
      `INSERT INTO identity.refresh_credentials(digest,session_id,expires_at)
       VALUES($1,$2,$3)`,
      [refresh.digest, refresh.sessionId, refresh.expiresAt],
    );
  }
```

Insert digest, family ID and absolute expiry. Plaintext refresh tokens are never passed to this SQL operation. Used generations are retained so reuse remains detectable after restart; cleanup must not remove them while their family can still be used.

### lockRefresh

```ts
/** Lock the family first, then reread generation state after any competing refresh commits. */
  async lockRefresh(digest: string): Promise<LockedRefresh | undefined> {
    // JOIN finds the owning account/family. AS maps SQL names to TypeScript field names.
    // FOR UPDATE OF s serializes every refresh generation belonging to this family.
    const session = (await this.client.query<SessionRecord>(
      `SELECT s.id,s.account_id AS "accountId",a.email,
              s.expires_at AS "expiresAt",s.revoked_at AS "revokedAt"
       FROM identity.sessions s
       JOIN identity.refresh_credentials r ON r.session_id=s.id
       JOIN identity.accounts a ON a.id=s.account_id
       WHERE r.digest=$1 FOR UPDATE OF s`,
      [digest],
    )).rows[0];

    // rows[0] is absent for an unknown digest; do not create a session for it.
    if (!session) return undefined;

    // A separate statement sees the winning request's used_at under READ COMMITTED.
    const refresh = (await this.client.query<RefreshRecord>(
      `SELECT digest,session_id AS "sessionId",expires_at AS "expiresAt",used_at AS "usedAt"
       FROM identity.refresh_credentials WHERE digest=$1`,
      [digest],
    )).rows[0];

    return refresh ? { session, refresh } : undefined;
  }
```

The query joins generation → session → account. AS maps snake_case SQL names to camelCase TypeScript names. `FOR UPDATE OF s` locks the family row, not just this generation. `.rows[0]` is the first result or undefined. After acquiring the lock, a separate SELECT reads the generation state: under PostgreSQL READ COMMITTED this observes a winning concurrent request's used_at update. It returns both records, or undefined when unknown. This lock is shared across server processes, unlike an in-memory boolean.

### useRefresh

```ts
/** Mark a generation used while the family lock prevents concurrent rotation. */
  async useRefresh(digest: string, now: Date): Promise<void> {
    await this.client.query(
      'UPDATE identity.refresh_credentials SET used_at=$2 WHERE digest=$1',
      [digest, now],
    );
  }
```

Save a timestamp rather than deleting the old credential record. The caller already holds the family lock. $1 identifies the digest; $2 supplies the trusted current time. This update and replacement insertion must commit together.

### revoke

```ts
/** Persist revocation for this login only; unrelated device sessions remain active. */
  async revoke(sessionId: string, now: Date, requestId: string = randomUUID()): Promise<void> {
    // Only the first transition queues an event, including when revocations race.
    const changed = await this.client.query<{ accountId: string }>(
      `UPDATE identity.sessions SET revoked_at=$2 WHERE id=$1 AND revoked_at IS NULL
       RETURNING account_id AS "accountId"`,
      [sessionId, now],
    );
    const account = changed.rows[0];
    if (!account) return;

    await enqueueRevocation(this.client, {
      id: randomUUID(),
      type: 'account.revoked', version: 1, source: 'identity',
      occurredAt: now.toISOString(), subject: account.accountId, requestId,
      data: { userId: account.accountId, sessionId },
    });
  }
```

Set revoked_at for exactly one family. COALESCE keeps an existing revocation timestamp rather than replacing it on repeat attempts. Other logins for the same account are unaffected.

### constructor

```ts
/** Reuse Identity's pool rather than creating another database owner. */
  constructor(private readonly pool: Pool) { }
```

Remember the supplied pool/connection. A pool manages reusable connections; a PoolClient is one reserved connection. The setup line opens no transaction by itself. SessionQueries receives a PoolClient; SessionRepository receives the shared Pool.

### ready

```ts
/** Fail readiness if the session migration has not been applied. */
  async ready(): Promise<void> {
    // LIMIT 0 checks that tables/columns are accessible without fetching credential rows.
    await this.pool.query('SELECT id FROM identity.sessions LIMIT 0');
    await this.pool.query('SELECT digest FROM identity.refresh_credentials LIMIT 0');
    await this.pool.query('SELECT id FROM identity.event_outbox LIMIT 0');
  }
```

LIMIT 0 validates table/column availability without retrieving session or refresh rows. It proves storage shape is accessible, not that production email delivery or every downstream service is ready.

### find

```ts
/** Read current family state so a valid JWT signature cannot bypass logout/replay revocation. */
  async find(sessionId: string): Promise<SessionRecord | undefined> {
    return (await this.pool.query<SessionRecord>(
      `SELECT s.id,s.account_id AS "accountId",a.email,
              s.expires_at AS "expiresAt",s.revoked_at AS "revokedAt"
       FROM identity.sessions s JOIN identity.accounts a ON a.id=s.account_id
       WHERE s.id=$1`,
      [sessionId],
    )).rows[0];
  }
```

Look up the token's family ID and join current email/account identity. This read is the second half of authentication: even a correctly signed access token is denied if its family has since been revoked or expired. The optional return type accounts for missing rows.

### transaction

```ts
/** Commit callback outcomes, roll back thrown failures and always release the connection. */
  async transaction<T>(work: (queries: SessionQueries) => Promise<T>): Promise<T> {
    // T is the callback's result type. Every query below uses this same reserved connection.
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // work is supplied by the service; returning from it commits, throwing rolls back.
      const result = await work(new SessionQueries(client));
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      // Release on success and failure so the pool does not run out of connections.
      client.release();
    }
  }
```

1. Reserve one connection with pool.connect.
2. BEGIN starts a transaction. Pass a SessionQueries instance using that same connection into work, the callback supplied by SessionService.
3. A normal callback return leads to COMMIT and its value is returned. `<T>` means preserve the callback's return type.
4. A thrown/rejected error leads to ROLLBACK and is rethrown.
5. finally releases the connection in either case. Returning undefined is still a normal return, which is essential when persisting replay revocation.

## sessions/service.ts

Business layer: session issuance, rotation and revocation. It calls storage and the established token provider without knowing HTTP cookie syntax.

[Open source](../../../services/identity/src/sessions/service.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { IdentityError } from '../registration/errors.js';

import type { VerifiedAccount } from '../registration/types.js';

import { SessionRepository } from './repository.js';

import { AccessTokens } from './tokens.js';

import type {
  AccessIdentity,
  RefreshRecord,
  SessionCredentials,
  SessionOperations,
  SessionRecord,
  SessionWriter,
} from './types.js';
```

Imports bring in runtime tools or type descriptions. `import type` disappears at compilation. Interfaces describe required fields; they do not create data, validate HTTP JSON or create database tables. See lesson 00 for syntax.

### digest

```ts
/** Keep refresh plaintext out of storage; these credentials contain 256 random bits. */
function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
```

Feed the high-entropy refresh text to Node's SHA-256 implementation and encode the result as hexadecimal for database lookup. The usable refresh credential is a separate random value. This code does not recover a token from its digest.

### unauthorized

```ts
/** Return a stable public denial without revealing credential or database details. */
function unauthorized(): IdentityError {
  return new IdentityError(401, 'INVALID_SESSION', 'Session is invalid or unavailable');
}
```

Construct one safe 401 IdentityError. Expected failures do not reveal whether a token was unknown, expired or revoked. The route error handler converts this error to Problem JSON.

### constructor

```ts
/** Use a fixed absolute login lifetime; rotation never extends the family indefinitely. */
  constructor(
    private readonly repository: SessionRepository,
    private readonly tokens: AccessTokens,
    private readonly now: () => number = Date.now,
    private readonly lifetimeMs = 30 * 24 * 60 * 60_000,
  ) {
    if (!Number.isSafeInteger(lifetimeMs) || lifetimeMs <= 0) {
      throw new Error('Invalid refresh lifetime');
    }
  }
```

Receive repository, token provider, optional clock and optional absolute lifetime. Defaults are Date.now and 30 days expressed in milliseconds. Reject invalid lifetimes. This is the lifetime of one family; rotation does not extend it. Injected dependencies make failure and clock-boundary tests possible.

### ready

```ts
/** Require migrated storage before accepting login/session operations. */
  async ready(): Promise<void> {
    await this.repository.ready();
  }
```

Await the repository's schema checks. This delegates storage readiness rather than duplicating SQL in the service.

### generation

```ts
/** Prepare a fresh opaque credential and the corresponding digest-only database record. */
  private generation(session: SessionRecord): { token: string; record: RefreshRecord } {
    // 32 random bytes become 43 URL-safe characters. The plaintext is returned only for delivery.
    const token = randomBytes(32).toString('base64url');

    return {
      token,
      record: {
        digest: digest(token),
        sessionId: session.id,
        // Every generation inherits the original login's absolute expiry.
        expiresAt: session.expiresAt,
        usedAt: null,
      },
    };
  }
```

Generate 32 random bytes, represented as 43 base64url characters. Return two values: token for delivery and record for storage. Store only its digest, the existing family ID, the family's original expiry and usedAt=null. The short object shorthand token means token: token. Do not log this result.

### response

```ts
/** Sign within the transaction; callers expose these credentials only after commit. */
  private async response(
    session: SessionRecord,
    refreshToken: string,
  ): Promise<SessionCredentials> {
    const accessToken = await this.tokens.issue({
      accountId: session.accountId,
      sessionId: session.id,
      email: session.email,
    });

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: this.tokens.lifetimeSeconds,
      refreshExpiresIn: Math.max(0, Math.floor((session.expiresAt.getTime() - this.now()) / 1000)),
    };
  }
```

Await access-token signing using the account, family and email. Construct the internal response with the refresh plaintext for delivery. expiresIn is access lifetime in seconds. refreshExpiresIn computes the remaining absolute family duration: Date.getTime returns milliseconds, subtract now, divide by 1000, round down and clamp at zero. Transport uses that internal field for cookie duration, then removes it from HTTP JSON.

### create

```ts
/** Join registration's transaction instead of committing the login on a second connection. */
  async create(account: VerifiedAccount, writer: SessionWriter): Promise<SessionCredentials> {
    // A new login gets a new family ID even when this account already has another login.
    const session: SessionRecord = {
      id: randomUUID(),
      accountId: account.id,
      email: account.email,
      expiresAt: new Date(this.now() + this.lifetimeMs),
      revokedAt: null,
    };
    const refresh = this.generation(session);
    // Prepare the signed result first; a signing failure must not leave committed session rows.
    const response = await this.response(session, refresh.token);

    await writer.createSession(session, refresh.record);
    return response;
  }
```

Create a new UUID for this login even if the account already exists. Set its absolute deadline and no recorded revocation. Prepare its generation and signed result, then await writer.createSession. The writer is registration's transaction adapter, so this method does NOT commit on an independent connection. If signing, session insertion, later OTP consumption or final commit fails, signup/session/consumption roll back together. The route receives credentials only after registration's transaction completes.

### refresh

```ts
/** Rotate once under the family lock; replay revocation must commit before the HTTP error. */
  async refresh(token: string, requestId: string = randomUUID()): Promise<SessionCredentials> {
    // Reject malformed input before attempting a database lookup; this does not establish validity.
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw unauthorized();

    const result = await this.repository.transaction(async (queries) => {
      const found = await queries.lockRefresh(digest(token));
      const now = new Date(this.now());

      if (!found || found.session.revokedAt) return undefined;

      // Destructuring gives local names to the two records returned by the repository.
      const { session, refresh } = found;

      if (refresh.usedAt) {
        // Reuse invalidates the whole family, including any newer credential already issued.
        await queries.revoke(session.id, now, requestId);
        return undefined;
      }

      if (session.expiresAt <= now || refresh.expiresAt <= now) return undefined;

      const next = this.generation(session);
      const response = await this.response(session, next.token);

      // Both writes commit together. An error restores the old generation to its prior state.
      await queries.useRefresh(refresh.digest, now);
      await queries.addRefresh(next.record);
      return response;
    });

    // Throw outside the callback so replay cannot roll back its own revocation.
    if (!result) throw unauthorized();
    return result;
  }
```

1. Validate the expected text shape before database lookup. Shape alone does not establish validity.
2. Enter repository.transaction and lock the matching family. Missing or revoked records return undefined.
3. If usedAt exists, persist family revocation and return undefined from the callback. It commits before the outer 401 is thrown. Throwing inside this branch would erase the revocation.
4. Reject expired family/generation. Prepare the replacement and sign its access token before changing persistent state.
5. Mark the old generation used and insert its replacement, then return credentials after COMMIT. A failure rolls back both writes.
6. Strict concurrent duplicate refresh allows one rotation; the losing request observes reuse and revokes the family, including the winner's replacement. Clients must serialize refresh requests; a retry after a lost response is not automatically safe.

### authenticate

```ts
/** Combine library verification with live session state for immediate Identity-side revocation. */
  async authenticate(token: string): Promise<AccessIdentity> {
    let identity: AccessIdentity;

    try {
      identity = await this.tokens.verify(token);
    } catch {
      throw unauthorized();
    }

    // Signature validity alone does not say whether this login has since been revoked.
    const session = await this.repository.find(identity.sessionId);

    // Bind token identity back to the stored account as well as checking deadline/revocation.
    if (!session || session.revokedAt || session.expiresAt.getTime() <= this.now() ||
      session.accountId !== identity.accountId || session.email !== identity.email) {
      throw unauthorized();
    }

    return identity;
  }
```

Verify the token through jose, converting token failures into the generic 401. Then read stored family state. Deny missing/revoked/expired families or mismatched account/email. Return verified identity only after both checks. The DB lookup makes Identity-side revocation immediate; another API that only checks signatures needs its own revocation integration.

### logout

```ts
/** Revoke the current family; valid signed tokens from other logins are unaffected. */
  async logout(token: string, requestId: string = randomUUID()): Promise<void> {
    const identity = await this.authenticate(token);

    await this.repository.transaction(async (queries) => {
      await queries.revoke(identity.sessionId, new Date(this.now()), requestId);
    });
  }
```

Authenticate the access token, then persist revocation of its family in a transaction. The current implementation returns 401 if that access token is already expired/revoked; repeated logout is not an unconditional 204. A different device family remains active.

## sessions/transport.ts

Framework boundary: FastifyRequest contains parsed headers/cookies; FastifyReply sets response headers/cookies. These functions do not decide registration ages or run SQL.

[Open source](../../../services/identity/src/sessions/transport.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
import type { FastifyReply, FastifyRequest } from 'fastify';

import { IdentityError } from '../registration/errors.js';

import type { SessionResponse } from '../registration/types.js';

// A literal union permits these two names only during TypeScript checking.
export type SessionClient = 'web' | 'mobile';
```

`SessionClient` permits web or mobile. Fastify supplies request/reply types. SessionResponse describes the internal result shape; public fields are selected explicitly before JSON is returned.

### sessionClient

```ts
/** Require an explicit transport; browser cookies additionally require an exact trusted Origin. */
export function sessionClient(request: FastifyRequest, webOrigin: string): SessionClient {
  const client = request.headers['x-circleup-client'];
  const origin = request.headers.origin;
  const hasCookies = request.cookies[accessCookie] || request.cookies[refreshCookie];

  if (client === 'web' && origin === webOrigin) return 'web';
  // Browser cookies cannot be relabeled as mobile to bypass the trusted-Origin requirement.
  if (client === 'mobile' && !origin && !hasCookies) return 'mobile';

  throw new IdentityError(403, 'INVALID_CLIENT_CONTEXT', 'Client context is not permitted');
}
```

Read X-CircleUp-Client, Origin and existing session cookies. A web request requires the configured exact Origin. A mobile request requires no Origin and no browser session cookies. Reject everything else with 403 before changing credentials. The required custom header plus restricted CORS prevents a normal cross-site form from supplying the accepted browser request shape; SameSite=Strict adds protection. The mobile label is a transport choice, not authentication.

### sendSession

```ts
/** Set secure browser cookies or return mobile credentials without exposing browser refresh secrets. */
export function sendSession(
  reply: FastifyReply,
  result: SessionResponse,
  client: SessionClient,
): SessionResponse {
  // Credentials should not be retained in HTTP caches.
  reply.header('Cache-Control', 'no-store');
  reply.header('Pragma', 'no-cache');

  // Select public fields explicitly so internal expiry metadata cannot leak into JSON.
  const publicResult = {
    accessToken: result.accessToken,
    expiresIn: result.expiresIn,
    tokenType: result.tokenType,
  };
  if (client === 'mobile') {
    return { ...publicResult, refreshToken: result.refreshToken };
  }
  if (!result.refreshToken) throw new Error('Refresh credential missing');

  reply.setCookie(accessCookie, result.accessToken, {
    ...cookieOptions,
    path: accessPath,
    maxAge: result.expiresIn,
  });
  // Rotation uses the remaining absolute lifetime instead of renewing a 30-day cookie indefinitely.
  reply.setCookie(refreshCookie, result.refreshToken, {
    ...cookieOptions,
    path: refreshPath,
    maxAge: result.refreshExpiresIn ?? 30 * 24 * 60 * 60,
  });

  // Current browser JSON still contains accessToken, but deliberately excludes refreshToken.
  return publicResult;
}
```

Set no-store/no-cache headers. Build only the public accessToken/expiresIn/tokenType fields, excluding refreshExpiresIn. Mobile adds refreshToken and sets no cookies. Web requires a refresh credential, sets Secure HttpOnly SameSite=Strict cookies, and omits refreshToken from JSON. Access cookie path is /v1; refresh cookie path is /v1/auth/session. maxAge uses seconds; refresh uses remaining family duration. Browser JSON still contains accessToken for compatibility, so do not claim it is inaccessible to JavaScript or store it in localStorage. HttpOnly protects the cookie itself.

### refreshCredential

```ts
/** Reject ambiguous cookie/body credentials rather than guessing which account to rotate. */
export function refreshCredential(
  request: FastifyRequest,
  client: SessionClient,
  body: { refreshToken?: string } | undefined,
): string {
  if (client === 'web' && body?.refreshToken !== undefined) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'Web refresh uses its cookie');
  }

  // The ternary chooses the transport; ?. safely reads an optional JSON body.
  const token = client === 'web' ? request.cookies[refreshCookie] : body?.refreshToken;

  if (!token) throw new IdentityError(401, 'INVALID_SESSION', 'Session is invalid or unavailable');
  return token;
}
```

Reject a body refresh token in web mode. The ternary selects the web cookie or mobile body token. `body?.refreshToken` reads an optional body safely. Missing credentials return 401; actual credential validity is checked by SessionService.refresh.

### accessCredential

```ts
/** Use the agreed access credential for logout, requiring the same browser request protection. */
export function accessCredential(request: FastifyRequest, client: SessionClient): string {
  const authorization = request.headers.authorization;

  if (client === 'web' && authorization) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'Web logout uses its cookie');
  }

  // The regular expression requires one Bearer credential; capture group [1] extracts its token.
  const token = client === 'web'
    ? request.cookies[accessCookie]
    : /^Bearer ([^\s]+)$/.exec(authorization ?? '')?.[1];

  if (!token) throw new IdentityError(401, 'INVALID_SESSION', 'Session is invalid or unavailable');
  return token;
}
```

For web logout, reject a competing Authorization header and select the access cookie. Mobile uses exactly Bearer followed by one non-whitespace token; regular-expression capture [1] extracts it. A missing match becomes undefined through optional chaining and causes 401. The service still verifies the token.

### clearSession

```ts
/** Clear cookies with the same scope and protections used when setting them. */
export function clearSession(reply: FastifyReply): void {
  reply.clearCookie(accessCookie, { ...cookieOptions, path: accessPath });
  reply.clearCookie(refreshCookie, { ...cookieOptions, path: refreshPath });
  reply.header('Cache-Control', 'no-store');
}
```

Clear the two cookies using their original paths and protections so the browser removes the correct stored entries. Also disable response caching. Clearing browser state alone would not revoke a database session; logout/replay operations do that separately.

## Wiring and how to run

[bootstrap.ts](../../../services/identity/src/bootstrap.ts) checks local configuration, constructs the repository/service/token provider, confirms migrations and starts the mTLS listener. It supplies `session: (account, transaction) => sessions.create(account, transaction)` to routes. Registration awaits that callback on its existing transaction. [server.ts](../../../services/identity/src/server.ts) owns HTTP startup and closes RPC/storage when HTTP stops. Normal production startup still lacks real delivery wiring and stays not-ready.

[http-schemas.ts](../../../services/identity/src/http-schemas.ts) contains readable runtime JSON schemas. routes.ts validates client context before signup/session changes. Cookie-only refresh uses an empty object when no JSON body was sent; this fixes the initial HTTPS test failure without requiring a dummy mobile token. Admin MFA remains explicitly unavailable.

Follow [the service setup instructions](../../../services/identity/README.md#na-a02-setup-and-operations). `pnpm run identity:setup` generates ignored local keys/certificates without reading or rewriting .env.identity.local. Copy the example's new public configuration/path settings into your existing local file, apply migrations through 003, then start the demo. Never replace existing key files just to clear an error: key rotation invalidates outstanding access credentials. Certificates expire after 30 days; renew deliberately and update the Groups fingerprint.

## Migration and modification checklist

Migration 002 adds sessions and refresh_credentials with account/session foreign keys and indexes. The runner now applies versions 1, 2 and 3 once; version 3 adds the transactional event outbox; it does not edit applied migration 001 or recreate accounts. Existing OTP hashes remain compatible. Tests use disposable databases; no development database migration was applied during this work.

To change access lifetime, update trusted token configuration, tests and this guide. To change family lifetime, update SessionService configuration and expiry tests; cookie duration already derives from remaining lifetime. To introduce key rotation, design an accepted-key set and overlap period explicitly; the current verifier accepts one configured key ID. To change web response/storage behavior, update OpenAPI, transport, clients and tests together.

## Staying signed in after a page refresh

**The problem.** The web app keeps the access token in memory. A page refresh empties that memory, so the member saw the sign-in form again, even though the browser still held a valid refresh cookie for up to 30 days.

**The fix.** When the page opens, [session.ts](../../../packages/member-ui/session.ts) asks Identity to exchange that cookie for a new token:

```ts
async restore(): Promise<void> {
  if (this.options.platform !== 'web' || this.identity) return;

  const epoch = this.generation;
  try {
    const result = await this.rotate();
    if (epoch === this.generation) this.accept(result);
  } catch {
    // Nobody is signed in here, or the network failed. The sign-in form is the right answer to both.
  }
}
```

Read it step by step:

1. `||` means "or". On mobile there is no browser cookie, and with an `identity` the member is already signed in. In both cases there is nothing to do.
2. `epoch` remembers which login attempt this is. `dispose()` raises `generation` when the page closes, so a late answer is ignored.
3. `accept` stores the new token in memory and draws the screen again.
4. `catch` stays quiet. A visitor who never signed in gets a 401 here, and that is normal. It does not call `changed()`, because that would tell the page a login had *ended* and drop an open invitation link.

JavaScript still cannot read the refresh token. The cookie is `HttpOnly`, so only the browser can send it. We did **not** put a token in `localStorage`, because any injected script could read it there.

### Why tabs must take turns

A refresh token works once. If the server sees the same one twice, it suspects theft and ends the whole login (see `refresh` above). Two tabs opening together would send the same cookie and sign the member out. `rotate` prevents that:

```ts
const send = () => this.call('session/refresh', undefined, 'POST', undefined, undefined, true);

const locks = globalThis.navigator?.locks;
return locks ? await locks.request('circleup-session-refresh', send) : send();
```

- `navigator.locks` is a browser feature shared by all tabs of one site. The second tab waits until the first has its answer and the new cookie is stored.
- `?.` gives `undefined` instead of an error where the feature does not exist, and then `send()` runs directly.
- The last `true` turns on `keepalive`. The browser then finishes the request, and stores the new cookie, even if the member refreshes the page again at that moment.

### Another person on the same browser

Tabs share one cookie. Suppose Nandha has tab 1 open and Pavi signs in on tab 2. When tab 1 refreshes its token, the answer belongs to Pavi. `access()` compares the user ids and signs tab 1 out instead of silently turning Nandha's screen into Pavi's.

### Limits and how to extend

- The login still ends 30 days after the code was entered. A page refresh does not extend it.
- A visitor who is not signed in causes one 401 line in the browser console when the page opens.
- Very quick repeated refreshes passed in Chrome, but if a used cookie is ever sent twice, the member must sign in again. That is the safe side to fail on. Do not relax the server's replay rule to hide it.
- The mobile app stores its refresh token separately and does not use `restore`.

**Try it.** Sign in, press F5, and look for `session/refresh` in the Network tab. Then sign out and press F5 again: which status do you get, and why does the page stay on the sign-in form?

**Interview question.** Why keep the refresh token in an `HttpOnly` cookie when `localStorage` would be simpler?

## Exercises and explain-back questions

1. Trace R1 → R2 → replay R1. Which database write survives the returned 401, and why?
2. Predict what happens if signing fails before useRefresh; find the rollback test proving the old generation remains usable.
3. Explain sub versus sid versus jti and why changing a decoded payload is not verification.
4. Trace the same response through web and mobile transport. Which fields/cookies differ? Which internal field never reaches JSON?
5. Why must every statement in registration use the same reserved connection? Why does a successful JavaScript object change not equal a committed database write?

Answers to check: family revocation commits because the callback returns; signing failure happens before persistent rotation; sub=account, sid=login, jti=individual JWT; browser refresh stays HttpOnly and mobile refresh goes in JSON; the repository commit is the atomic boundary. Suggested exercises are not extra changes already implemented.

## Verification and remaining boundaries

Node 24 tests cover access verification/expiry, request protection, durable signup/session rollback, strict concurrent refresh, replay revocation, device isolation, absolute expiry, signing failure, real HTTPS cookies and real mTLS Groups interoperability. See [lesson 09](09-verification-and-handoff.md) for final command results. A06 now implements MFA step-up and owner live-session checks; see [live revocation and TLS](../realtime/11-live-revocation-and-tls.md). Real provider delivery, frontend secure storage and production deployment remain separate work. Learning files remain local under the existing ignore rule.


---

[Previous: Durable registration](06-durable-registration.md) · [Course index](README.md) · [Next: Private eligibility](08-join-eligibility.md)


## NA-A03 extension

Logout/replay now pass request correlation into conditional revocation. The same transaction queues one durable event per family transition; existing non-HTTP callers receive an autogenerated correlation UUID by default. Migration 003 is required in addition to 001/002. Identity authentication still checks its own DB synchronously; asynchronous Realtime projection does not replace that immediate check. Continue to [the producer walkthrough](12-outbox-code-and-logic.md).
