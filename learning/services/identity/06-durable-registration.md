# 06 · Registration service and PostgreSQL repository

[Previous: Registration age](05-registration-age-policy.md) · [Course index](README.md) · [Next: Sessions and tokens](07-sessions-and-tokens.md)

**Study goal:** Trace SQL locking, signup and the shared session transaction. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


The old store.ts combined SQL and business rules. It is now split into [service.ts](../../../services/identity/src/registration/service.ts), [repository.ts](../../../services/identity/src/registration/repository.ts), [types.ts](../../../services/identity/src/registration/types.ts) and [errors.ts](../../../services/identity/src/registration/errors.ts). That structural cleanup preserved behavior. NA-A02 then added migration 002, real session issuance and the transaction-aware session callback described below.

## The responsibilities

```text
Fastify route → RegistrationService → OtpRules / age rules
                      ↓
             RegistrationRepository interface
                      ↓
             PostgresRegistrationRepository → SQL
```

The service decides what should happen. The repository knows how to read/write PostgreSQL and protect a transaction. An interface names the operations they agree on; TypeScript checks that an implementation provides them. This is a small separation, not a second web framework.

## 1. Shared contracts, not database imports

```ts
export interface RegistrationOperations extends OtpIssuer {
  ready(): Promise<void>;
  verify(email: string, code: string, profile: RegistrationProfile | undefined, session: SessionFactory): Promise<SessionResponse>;
}
```

extends adds OtpIssuer's issue method to this interface. Promise means the result arrives asynchronously. Routes accept this interface, so they no longer import a concrete PostgreSQL store class. RegistrationProfile, VerifiedAccount and SessionResponse also live in types.ts. IdentityError lives separately in errors.ts and contains safe public error details, not provider credentials.

```ts
export interface RegistrationRepository {
  ready(): Promise<void>;
  transaction<T>(email: string, work: (transaction: RegistrationTransaction) => Promise<T>): Promise<T>;
}
```

T is a placeholder for the callback's returned type: the repository returns that same type after committing. work is a function supplied by the service. RegistrationTransaction lists the reads/writes available inside it, rather than exposing a PoolClient to business code.

## 2. Construct the application flow

```ts
constructor(private readonly repository: RegistrationRepository, secret: Buffer, options: OtpOptions = {}) {
  this.otp = new OtpRules(secret, options);
}
```

The constructor receives a repository rather than creating one itself. private readonly is shorthand for storing the argument as an instance field. Secret and optional clock/generator configure the same OtpRules used by memory tests. No SQL appears in this service.

emailKey preserves the existing account convention: trim whitespace, validate basic shape/length, lowercase the DNS domain, preserve local-part case. requireProfile checks required signup fields. ready delegates to the repository. These helpers have purpose comments directly above their code.

## 3. Keep transaction ownership in the repository

```ts
const client = await this.pool.connect();
try {
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`identity:email:${email}`]);
  const result = await work(new PostgresRegistrationTransaction(client));
  await client.query('COMMIT');
  return result;
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally { client.release(); }
```

A pool reuses connections; connect reserves one until release. Every transaction statement must use that same connection. The per-email lock also protects first-time requests with no row yet. Other transactions for the same email wait until commit/rollback. The callback receives a transaction adapter built around the reserved connection.

The $1 placeholder receives the separate argument array; user text is not inserted into SQL. A hash collision can make unrelated emails wait, but full email values still identify database records. finally always releases the connection. Throwing rolls back; returning commits. This distinction is central to attempt limits.

## 4. SQL stays behind meaningful operations

```ts
/** Map SQL timestamp/column names to the shared OTP record; do not evaluate the code here. */
  async findChallenge(email: string): Promise<OtpChallenge | undefined> {
    const row = (await this.client.query<ChallengeRow>('SELECT * FROM identity.email_challenges WHERE email=$1', [email])).rows[0];
    if (!row) return undefined;

    return {
      id: row.id,
      digest: row.digest,
      expiresAt: row.expires_at.getTime(),
      resendAt: row.resend_at.getTime(),
      failedAttempts: row.failed_attempts,
      consumed: row.consumed,
    };
  }
```

PostgreSQL columns use snake_case and pg returns Date objects for timestamps. The repository maps them to the shared camelCase record and epoch milliseconds. It does not check expiry or compare digits. This is data mapping, not a second OTP implementation.

Other methods follow the same boundary: saveChallenge upserts a prepared record; saveAttempts writes the chosen count; consumeChallenge marks successful use; findAccount reads only ID/email; readPolicy locks and resolves the scoped policy; insertAccount saves an already validated profile. The original schema is in [migration 001](../../../services/identity/migrations/001_identity_registration.sql). [Migration 005](../../../services/identity/migrations/005_scoped_policy.sql) adds scoped storage. See [scoped policy](13-scoped-policy.md).

## 5. Issuance orchestration

```ts
return this.repository.transaction(key, async (transaction) => {
  const issued = this.otp.issue(key, await transaction.findChallenge(key));
  if (!issued.issued) return issued;
  await transaction.saveChallenge(key, issued.challenge);
  return { issued: true, deliveryId: issued.challenge.id, code: issued.code, expiresAt: issued.expiresAt };
});
```

Read the old record under the lock, ask shared rules to prepare issuance, save it, then commit before delivery begins. A cooldown returns without writing. The trusted delivery caller receives digits, expiry and the saved UUID. It uses the UUID to recheck the active challenge before sending. The digest stays in Identity.

## 6. Failed attempts must commit

```ts
const challenge = await transaction.findChallenge(key);
const failuresBefore = challenge?.failedAttempts;
const decision = this.otp.verify(key, code, challenge);
if (!decision.verified) {
  if (challenge && challenge.failedAttempts !== failuresBefore) await transaction.saveAttempts(key, challenge.failedAttempts);
  return undefined;
}
```

?. reads a property only if the object exists. Shared rules mutate the returned challenge's attempt count on a wrong code. The service compares it with the previous count and saves only a real change. Missing/expired/consumed/locked challenges do not increment it. Returning undefined lets the transaction commit. Afterward, the service converts that result to the generic INVALID_OTP error. Throwing inside this branch would undo the failed-attempt update.

## 7. Registration still belongs to the same transaction

```ts
let account = await transaction.findAccount(key);
if (!account) {
  const validProfile = this.requireProfile(profile);
  const policy = await transaction.readPolicy(validProfile.region);
  const age = checkRegistrationAge(validProfile.dateOfBirth, now.toISOString().slice(0, 10), {
    registrationAgeMin: policy.ageMin, registrationAgeMax: policy.ageMax,
  });
  if (!age.eligible) throw new IdentityError(age.reason === 'INVALID_DATE_OF_BIRTH' ? 400 : 403,
    age.reason, 'Registration date of birth does not satisfy the policy');
  account = { id: randomUUID(), email: key };
  await transaction.insertAccount(account, validProfile, now, policy.version);
}
```

Existing accounts keep their profiles. New accounts need a valid profile and permitted age. toISOString converts the trusted instant to UTC; slice selects YYYY-MM-DD. DOB remains a calendar date in Identity's database. Policy bounds are inclusive. Invalid signup throws inside the callback, so no account or code consumption commits.

For example, at 2026-12-18T00:00:00Z, DOB 2008-12-18 passes a minimum of 18. DOB 2008-12-19 fails. Region-specific IANA cutoff selection remains planned; the current rule is UTC.

## 8. Consume only after the session boundary succeeds

```ts
const result = await session({ ...account, emailVerified: true }, transaction);
if (!result.accessToken || result.tokenType !== 'Bearer' || !Number.isSafeInteger(result.expiresIn) || result.expiresIn < 0) {
  throw new Error('Invalid session response');
}
await transaction.consumeChallenge(key);
return result;
```

Shared OTP rules marked a local challenge object consumed after a match, but the database is not changed until consumeChallenge. Profile/age/session errors therefore leave the stored code unconsumed. The account insert is also rolled back. NA-A02 now passes this same transaction as a SessionWriter into an asynchronous session operation. The configured demo signs access tokens and persists the initial session/refresh generation on this connection. A failure rolls back account, session and consumption together; see lesson 07 for the actual implementation.

## Understand the helpers before changing signup

The durable service's actual normalization block is:

```ts
const trimmed = email.trim();
if (!trimmed || trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
  throw new IdentityError(400, 'INVALID_EMAIL', 'Provide a valid email');
}
const at = trimmed.lastIndexOf('@');
return trimmed.slice(0, at) + trimmed.slice(at).toLowerCase();
```

trim removes surrounding whitespace. The regular expression checks basic shape; the HTTP schema also validates input before this helper runs. lastIndexOf finds the position of the final @. slice before it preserves the local part; slice from it includes the @ and domain, which is lowercased. For ` Ana@EXAMPLE.ORG ` the stored key is `Ana@example.org`. It does not become `ana@example.org`. This convention affects both record lookup and email locking, so do not change it without considering existing account keys.

requireProfile checks that a new profile exists, displayName has meaningful text and fits 80 characters, region has exactly two uppercase letters, and consentVersion is nonempty and fits 40 characters. A region string such as IN is currently a profile field, not a timezone selector. Date format/calendar and permitted age are checked by the HTTP schema and age rule at their respective boundaries. The service remains useful outside HTTP, which is why business checks also live here.

```ts
if (!response) throw new IdentityError(401, 'INVALID_OTP', 'Code is invalid or unavailable');
return response;
```

These lines execute after awaiting the repository transaction in verify. A denied-code callback returns undefined; the repository commits any saved attempt count and returns undefined; only then does the service throw this public error. A successful callback returns the session response instead. Trace the two returns carefully: a callback return and a service return happen at different levels.

## Connection setup is different from a migration

[database.ts](../../../services/identity/src/registration/database.ts) creates a pool:

```ts
export function createIdentityPool(connectionString = process.env.IDENTITY_DATABASE_URL): pg.Pool {
  if (!connectionString) throw new Error('IDENTITY_DATABASE_URL is required');
  return new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000, statement_timeout: 10_000 });
}
```

The parameter's default is used when a caller supplies no connection string. The URL comes from local environment configuration; never paste its real value into a guide or commit. A pool manages reusable connections. max limits the pool to 10 connections; connectionTimeoutMillis bounds connection acquisition; idleTimeoutMillis controls idle connections; statement_timeout bounds individual database statements. Creating a pool does not create a database or apply tables. Readiness performs actual queries, so pool construction alone does not prove PostgreSQL is usable.

`pnpm run identity:migrate` takes the migrate branch in cli.ts. It calls createIdentityPool, awaits migrateIdentity, prints success, and closes the pool in finally, even on an error. [migrate.ts](../../../services/identity/src/registration/migrate.ts) reserves one connection, begins a transaction and checks the target:

```ts
const database = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0].name;
if (database !== 'circleup_identity') throw new Error('Identity migrations require circleup_identity');
```

The query's generic describes the row shape to TypeScript. SQL's AS name names the result field. rows[0] selects the first returned row; .name reads it. The check prevents applying Identity's schema to another service's database. You must create the dedicated database first using your local PostgreSQL setup.

Next, a migration-specific transaction lock prevents two runners applying the same version together. The function creates the identity schema and schema_migrations table if missing. A schema is a namespace grouping database objects; a table stores rows. It then runs this version check:

```ts
if (!(await client.query('SELECT version FROM identity.schema_migrations WHERE version=1')).rowCount) {
  await client.query(readFileSync(new URL('../../migrations/001_identity_registration.sql', import.meta.url), 'utf8'));
  await client.query('INSERT INTO identity.schema_migrations VALUES (1)');
}
```

rowCount indicates whether the version is already recorded. If absent, read the SQL file relative to this module and execute it, then record version 1 in the same transaction. import.meta.url identifies the running module; new URL resolves the relative file. readFileSync reads its text before submitting SQL. The migration commits on success, rolls back on error, and always releases the connection. Rerunning skips an already recorded version. The demo command does not run this migration automatically.

Use the operational [service README](../../../services/identity/README.md) for setup commands. Expected migration output is `Identity migration is current`; expected demo output includes a listener at 127.0.0.1:8101. If the CLI prints its generic failure message, check action, environment, server availability, credentials/permissions and whether migration ran. That message alone cannot identify which dependency failed. Do not expose raw connection strings while investigating.

## Which database operation belongs where?

| Repository method | Purpose | Important boundary |
| --- | --- | --- |
| ready | Check tables and the global policy in scoped storage | Does not create schema or verify real delivery/session providers. |
| findChallenge | Read and map a protected OTP record | Returns undefined if no row exists. |
| saveChallenge | Insert or replace the email's prepared challenge | ON CONFLICT updates the existing row; issuance resets state. |
| saveAttempts | Save the count chosen by OTP rules | Caller holds the email lock. |
| consumeChallenge | Mark the stored challenge consumed | Called only after account/session checks succeed. |
| findAccount | Read ID/email | Does not return DOB to the session factory. |
| readPolicy | Take a shared advisory lock and resolve bounds/version | Holds policy edits until this transaction ends. |
| insertAccount | Save validated profile and policy version | Parameter array keeps values separate from SQL text. |

An upsert means insert when missing, otherwise update the matching record. BEGIN/COMMIT/ROLLBACK create the atomic boundary: changes succeed together or are undone together. The per-email advisory lock is an additional concurrency rule; it serializes the whole decision even when the email has no challenge row yet. Neither a TypeScript interface nor await by itself provides this protection.

## Verify and modify independently

The existing 13 PostgreSQL acceptance tests now construct RegistrationService(new PostgresRegistrationRepository(pool), secret, options). Their assertions remain: one concurrent success, durable wrong attempts, expiry, UTC boundaries, rollback, replacement and the connected HTTP/mailbox flow. All 84 Identity-specific tests passed on Node 24 against the refactored source in the first refactor check; final full checks are recorded in lesson 09.

Change an OTP rule in OtpRules, a signup decision in RegistrationService, or SQL in the repository. Do not move locks outside the transaction to make the code look shorter. Exercise: locate the exact line that causes wrong attempts to commit and explain why account validation takes a different failure path.

The earlier SQL/service cleanup needed no migration. Current session-enabled startup requires migrations through 003: NA-A02 added session tables in 002, and NA-A03 adds the revocation outbox in 003. Existing account records and OTP hash format remain compatible with the same OTP secret. The migration runner applies missing versions once; [lesson 12](12-outbox-code-and-logic.md) explains the new table and atomic revocation. Production delivery, policy approval, cleanup and complete abuse controls remain follow-up work. [The contact proposal](../../../services/identity/VERIFIED_CONTACT.md) still requires Pavi's agreement.


---

[Previous: Registration age](05-registration-age-policy.md) · [Course index](README.md) · [Next: Sessions and tokens](07-sessions-and-tokens.md)
