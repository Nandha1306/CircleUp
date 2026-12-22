# 02 · Connected NA-A01: Fastify, OTP and registration

[Previous: Whole flow and changes](01-flow-and-changes.md) · [Course index](README.md) · [Next: OTP lifecycle](03-otp-lifecycle.md)

**Study goal:** Trace command → providers → route → response. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


Read [routes.ts](../../../services/identity/src/routes.ts), [server.ts](../../../services/identity/src/server.ts), [cli.ts](../../../services/identity/src/cli.ts), [route tests](../../../tests/identity-routes.test.ts) and [database acceptance tests](../../../tests/identity-registration-db.test.ts). The service README has environment and command instructions. This lesson explains actual code; session authentication is explained in lesson 07.

## Before the first request: read startup in execution order

These files run setup before any user request. Read the excerpt, then explain the language behavior and the project reason separately. Runtime environment values are not shown in the guide; configuration names are not credentials.

### 1. cli.ts chooses the command

```ts
/** Run the requested migrate/demo command, refusing production fixtures and closing migration connections. */
async function main() {
  const action = process.argv[2];
  if (action === 'demo') {
    if (process.env.NODE_ENV === 'production') throw new Error('Demo is forbidden in production');
    process.env.CIRCLEUP_LOCAL = '1';
    process.env.IDENTITY_DEMO_MODE = '1';
    await import('./server.js');
  } else if (action === 'migrate') {
    const pool = createIdentityPool();
    pool.on('error', () => console.error('Identity database connection failed'));
    try { await migrateIdentity(pool); console.log('Identity migration is current'); }
    finally { await pool.end(); }
  } else throw new Error('Choose migrate or demo');
}
```

`async function main()` defines the command entry function. process.argv is Node's command-argument array; position 2 is demo or migrate for this script. `===` compares without converting types. In demo mode, reject production, set two local flags and await import(): loading server.ts executes its top-level startup. The flags must be set before that import.

In migrate mode, create the pool, attach a safe pool-error callback, await migration and print success. finally closes connections whether migration succeeds or throws. An unknown action throws instead of guessing what command was intended. The bottom of cli.ts calls main and catches failures, printing a generic message and setting exitCode=1. It avoids dumping database connection details. Migration does not start HTTP, and demo does not silently run migrations.

### 2. database.ts creates the shared pool

```ts
/** Create a reusable Identity-only pool with bounded connection waits, query times and idle lifetime. */
export function createIdentityPool(connectionString = process.env.IDENTITY_DATABASE_URL): pg.Pool {
  if (!connectionString) throw new Error('IDENTITY_DATABASE_URL is required');
  return new pg.Pool({
    connectionString, max: 10, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 10_000, statement_timeout: 10_000
  });
}
```

The argument defaults to IDENTITY_DATABASE_URL only when not supplied. `new pg.Pool` constructs a connection manager: max limits it to ten connections, acquisition waits are bounded at 5000 ms, idle lifetime and statement timeout are 10000 ms. These are durations, not local-time calendar dates. A pool object does not create a database or prove a connection is healthy. It does not apply migrations. Later methods reserve a PoolClient; each transaction must keep using that same client. Keeping one pool avoids opening an independent pool on every request. Lesson 06 explains migrateIdentity and the SQL transaction.

### 3. server.ts selects guarded providers

```ts
const demo = process.env.IDENTITY_DEMO_MODE === '1';
if (demo && (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production')) {
  throw new Error('Identity fixtures require non-production local mode');
}
const pool = demo ? createIdentityPool() : undefined;
let providers: Awaited<ReturnType<typeof localIdentity>> | undefined;

try {
  providers = pool ? await localIdentity(pool) : undefined;
} catch (error) {
  await pool?.end();
  throw error;
}
```

`demo` is a boolean derived from configuration text. The guard rejects production/local-mode misuse. The ternary creates a pool only for the explicitly configured demo; otherwise it leaves dependencies absent and routes fail closed. `let` allows assigning providers after setup. `ReturnType<typeof localIdentity>` describes what that function returns; Awaited unwraps its Promise, and `| undefined` permits the unconfigured case. These type expressions do not execute the function. The try block awaits actual provider setup. If it fails, optional chaining closes the pool when one exists, then rethrows; do not continue with half-initialized providers.

### 4. bootstrap.ts checks configuration before starting work

```ts
if (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production') {
    throw new Error('Local Identity providers require non-production local mode');
  }
  const secret = process.env.IDENTITY_OTP_SECRET;
  const webOrigin = process.env.IDENTITY_WEB_ORIGIN;
  const tlsDirectory = process.env.IDENTITY_GRPC_TLS_DIR;
  const fingerprint = process.env.IDENTITY_GROUPS_CERT_FINGERPRINT;

  if (!secret || !/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('Identity OTP secret configuration is invalid');
  }
  if (!webOrigin || new URL(webOrigin).origin !== webOrigin || !webOrigin.startsWith('https://')) {
    throw new Error('Identity requires an exact HTTPS web origin');
  }
  if (!tlsDirectory || !fingerprint) {
    throw new Error('Identity eligibility TLS configuration is incomplete');
  }
```

Check non-production local mode first. Read configuration references into const bindings; missing/invalid OTP secret, an origin that is not an exact HTTPS origin, or missing TLS paths/fingerprint cause startup failure. The regex checks 64 hexadecimal characters, representing 32 bytes; Buffer.from later decodes those configured bytes. The Origin check deliberately rejects a trailing path/slash or an HTTP origin. Checking config early means errors happen before accepting account operations. This is setup validation, not HTTP request validation.

### 5. bootstrap.ts constructs application objects

```ts
const registration = new RegistrationService(
    new PostgresRegistrationRepository(pool),
    Buffer.from(secret, 'hex'),
  );
  const sessions = new SessionService(new SessionRepository(pool), await configuredTokens());
  await registration.ready();
  await sessions.ready();
  // Construct guarded delivery before binding RPC so a fixture guard cannot leak a listener.
  const delivery = new FakeOtpMailbox();
```

Read nested new expressions from inside out. The registration repository receives the existing pool; the registration service receives that repository and OTP secret. SessionRepository receives the same pool, and SessionService receives it plus the awaited configured token provider. Sharing a pool does not by itself share a transaction: the explicit transaction writer is what makes initial signup/session writes atomic. ready() performs real schema queries. Build the guarded fake mailbox before binding RPC so a guard failure cannot leave a listener running. These instances are reused; none of this issues a user OTP yet.

### 6. bootstrap.ts starts the private listener and supplies route dependencies

```ts
// mTLS authenticates the certificate; the fingerprint authorizes the Groups workload specifically.
  const pem = (name: string) => readFileSync(join(tlsDirectory, `${name}.pem`));
  const listener = await startEligibility(new EligibilityService(new PostgresEligibilityAccounts(pool)), {
    host: '127.0.0.1',
    port: 9101,
    credentials: grpc.ServerCredentials.createSsl(pem('ca'), [{
      private_key: pem('key'),
      cert_chain: pem('cert'),
    }], true),
    allowedClientFingerprint: fingerprint,
  });

  const dependencies: IdentityDependencies = {
    registration,
    sessions,
    webOrigin,
    delivery,
    session: (account, transaction) => sessions.create(account, transaction),
  };
```

The small pem callback reads the named certificate file from the configured directory. createSsl receives CA, server key/certificate and true, requiring a client certificate. The listener also checks the authorized Groups leaf fingerprint; lesson 08 separates TLS authentication from service authorization. new EligibilityService receives a database adapter rather than querying another service's database.

The dependencies object gives routes the registration service, session service, web origin, mailbox and a session function. Shorthand registration means registration: registration. `(account, transaction) => ...` is a callback: registration will call it after successful OTP/profile checks. Its second argument preserves the current transaction. The callback does not execute while constructing this object. bootstrap returns both route dependencies and the listener handle so shutdown can stop it.

### 7. server.ts registers handlers, listens and cleans up

```ts
const app = createService('identity', (app) => register(app, providers?.dependencies));
if (pool) {
  // Log a safe idle-pool error and close connections whenever Fastify shuts down.
  pool.on('error', () => app.log.error('Identity database connection failed'));
  app.addHook('onClose', async () => {
    providers?.listener.server.forceShutdown();
    await pool.end();
  });
}
// Local demos bind only to this machine; deployed TLS listeners remain on the private container interface.
try {
  await app.listen({ port: 8101, host: process.env.CIRCLEUP_LOCAL === '1' ? '127.0.0.1' : '0.0.0.0' });
} catch (error) {
  await app.close();
  throw error;
}
// Stop accepting work and run close hooks when the terminal/container asks the process to stop.
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
```

createService creates Fastify and invokes the registration callback, attaching routes. `providers?.dependencies` passes undefined safely when providers are absent. A pool error is logged with a generic message. onClose is a Fastify lifecycle hook: it stops RPC and closes the pool when the application closes. listen begins accepting work on port 8101; local mode binds loopback. If listen itself fails, close the already-started providers before rethrowing. SIGINT/SIGTERM handlers request app.close when the terminal/container stops the process. `void` intentionally discards that returned Promise in the signal callback; it does not mean the function returns nothing at runtime. Shutdown prevents leaked connections/listeners.

The shared createService function uses HTTP only in guarded local mode; its non-local listener uses configured mTLS HTTPS. Secure browser-cookie integration must use HTTPS. The tests exercise actual HTTPS independently, not merely a response header from a plaintext injection test.

## The complete request path

```text
POST /v1/auth/otp/request
 → Fastify validates email → coordinator awaits PostgreSQL issuance
 → committed protected challenge → fake mailbox captures plaintext message
 → HTTP 202 { accepted: true }

POST /v1/auth/otp/verify
 → Fastify validates body → service asks repository to lock email → shared rules check challenge
 → for a new account: validates profile + UTC age policy → inserts account
 → persist initial signed session → consumes code → COMMIT → HTTP 200
```

An existing user skips profile creation but must verify a new valid code. OTP request responses have the same shape whether an account exists or not. The fake mailbox is read inside trusted tests, never through a public HTTP endpoint.

## 1. What a route is

```ts
app.post<{ Body: { email: string } }>('/v1/auth/otp/request', {
  preValidation: async (request) => { assertProperties(request.body, ['email']); },
  schema: requestOtpSchema,
}, async (request, reply) => {
  // The actual handler continues in the next excerpt.
});
```

app is the Fastify application object. post registers a handler for POST and that path. The generic <{ Body: ... }> tells TypeScript the expected body shape so request.body.email is recognized. It does not validate incoming JSON by itself. requestOtpSchema is imported from http-schemas.ts and performs runtime validation: required means email must exist, and the email schema checks format/length. Keeping expanded schemas in that file makes the route handler easier to read. The schema does not replace the business validation in the service.

preValidation is a Fastify lifecycle hook, called before schema validation. Our assertProperties rejects unknown keys because Fastify's default validator can otherwise strip them. This preserves additionalProperties:false behavior without changing shared server settings for other services.

## 2. Request code handling

```ts
const result = await requestOtp.request(request.body.email);
if (!result.sent) {
  if (result.reason === 'RESEND_COOLDOWN') {
    reply.header('Retry-After', Math.ceil(result.retryAfterMs / 1000));
    throw new IdentityError(429, 'RESEND_COOLDOWN', 'Wait before requesting another code');
  }
  throw new IdentityError(503, 'DELIVERY_UNAVAILABLE', 'Code delivery is unavailable');
}
return reply.code(202).send({ accepted: true });
```

await waits for durable issuance and delivery completion. result.sent distinguishes success from the union's failure forms. HTTP Retry-After uses seconds, so divide milliseconds by 1000 and round upward. We throw a domain error for the shared error handler to format; throwing here happens after the store transaction, so a delivery failure retains the challenge/cooldown.

reply.code selects the HTTP status; send writes JSON. No code, account ID or profile is included. 202 means the request was accepted; fake capture is not actual email delivery.

## 3. Verify delegates to the registration service

```ts
if (!dependencies) throw new IdentityError(503, 'DEPENDENCY_UNAVAILABLE', 'Identity is unavailable');
    if (request.body.admin) throw new IdentityError(503, 'ADMIN_MFA_UNAVAILABLE', 'Admin MFA is not configured');
    const client = dependencies.sessions
      ? sessionClient(request, dependencies.webOrigin!)
      : undefined;
    const result = await dependencies.registration.verify(
      request.body.email,
      request.body.code,
      request.body.profile,
      dependencies.session,
    );

    return client ? sendSession(reply, result, client) : result;
```

dependencies contains a registration application interface, delivery and session response factory. The route no longer imports a concrete SQL store. RegistrationService applies rules and asks its repository to manage the transaction. A server without providers fails closed rather than inventing authentication. Admin requests are explicitly unavailable until MFA is implemented. Fastify waits for the returned Promise.

For a new account, this is a valid body example using a fake code retrieved from a test mailbox:

```json
{
  "email": "ana@example.org",
  "code": "012345",
  "profile": {
    "displayName": "Ana",
    "dateOfBirth": "2000-01-01",
    "region": "IN",
    "consentVersion": "v1"
  }
}
```

The digits are an example, not a code accepted universally. The generator is random outside deterministic tests. Schema rejects missing fields before account logic; the store also rejects invalid calendar dates/age and empty meaningful profile values.

## 4. Stable error responses

```ts
reply.code(status).type('application/problem+json').send({
  type: `urn:circleup:error:${status}`,
  title: known ? error.message : status < 500 ? 'Invalid request' : 'Identity is unavailable',
  status,
  code: known ? error.code : status < 500 ? 'INVALID_REQUEST' : 'DEPENDENCY_UNAVAILABLE',
  requestId: request.id,
});
```

This excerpt is inside setErrorHandler. Only our IdentityError messages are deliberately public; unexpected SQL/provider messages are not returned. request.id connects a response to request logs without copying DOB or code. Error type and schema follow OpenAPI's Problem shape. TypeScript's FastifyError type makes statusCode accessible in the handler, but unknown runtime failures still receive a generic 503.

## 5. Liveness and readiness differ

The shared server already exposes healthz and readyz. Identity's onRequest hook intercepts readyz and calls registration.ready(), which delegates actual database checks to the repository. Missing configuration or failed storage returns 503. healthz answers whether the HTTP process is alive; it does not promise dependencies are healthy. The default production bootstrap has no real delivery/session providers and therefore remains not-ready even though its process can start with mTLS certificates.

## 6. Demo wiring and the durable session boundary

The old unsigned response fixture has been replaced in configured demo startup. bootstrap.ts supplies this actual callback:

```ts
session: (account, transaction) => sessions.create(account, transaction),
```

Registration awaits it on the existing transaction. The session service signs a member access JWT and inserts the login/refresh digest before OTP consumption commits. Failure rolls back all these changes. Tests may still inject explicit fixture callbacks to isolate registration behavior. Do not confuse those unit fixtures with the configured demo. Admin MFA remains unavailable; real email delivery and cross-service revocation propagation are separate integrations.

Session-enabled verify/refresh/logout require X-CircleUp-Client. Use mobile for Postman with no Origin/cookies; use web with the exact configured Origin and browser credentials. See lesson 07 for cookie paths, request protection and refresh replay. The OTP example digits below are never universal codes.

## Run the flow yourself

Follow the configuration steps in [the service README](../../../services/identity/README.md#run-the-connected-na-a01-demo). Then run:

```sh
pnpm run identity:setup
# Add the new settings from config.example.env to your existing local env file.
pnpm run identity:migrate
pnpm run identity:demo
```

Expect a listener at 127.0.0.1:8101. No codes are logged. To observe complete verification, use a debugger on the fake mailbox instance or the opt-in acceptance test; the standalone server deliberately exposes no inbox endpoint.

```powershell
$env:IDENTITY_DB_TEST = '1'
# Set IDENTITY_DATABASE_URL from your dedicated local test configuration; never production.
pnpm exec vitest run tests/identity-registration-db.test.ts
```

Expected: all 13 database tests pass, including a Fastify request/mailbox/verify round trip. Normal pnpm test skips the opt-in database suite, so a normal green check alone is not database evidence.

## Worked example: trace Ana's request and signup

Assume a fresh dedicated test database, development settings, a trusted clock of 2026-12-19T12:00:00Z and no account for ana@example.org. The code below is illustrative test data: use the actual generated code when testing manually. A deterministic test can inject digits; the running demo does not accept a universal fake code.

Send this body to POST /v1/auth/otp/request:

```json
{ "email": "ana@example.org" }
```

| Step | Code being called | Value or effect |
| --- | --- | --- |
| 1 | Fastify preValidation, then schema | Only email is allowed; its value must be valid email text. |
| 2 | requestOtp.request(request.body.email) | Coordinator receives ana@example.org. |
| 3 | RegistrationService.issue → emailKey | Canonical key stays ana@example.org. |
| 4 | repository.transaction → findChallenge | Reserve a connection, BEGIN, lock email; no prior challenge is found. |
| 5 | OtpRules.issue | Prepare a fresh challenge and delivery digits, for example '012345'. |
| 6 | transaction.saveChallenge → COMMIT | Save protected record with 0 attempts, consumed=false, expiry 12:05, resend allowed at 12:01. |
| 7 | delivery.send | Fake mailbox captures the digits after the database commit. |
| 8 | coordinator returns { sent: true } | This is an internal result, not the HTTP body. |
| 9 | reply.code(202).send({ accepted: true }) | Client sees acceptance only. |

The database has a challenge but still no account. The fake mailbox has plaintext digits; the saved challenge has a digest. Those are two different objects with different purposes. PostgreSQL persistence does not make the fake mailbox durable.

After retrieving the actual code through the debugger, send the example verify body shown earlier, with DOB 2000-01-01 and that code:

| Step | Code being called | Value or effect |
| --- | --- | --- |
| 1 | Fastify validates body/profile | Required fields and six-digit code shape pass. |
| 2 | dependencies.registration.verify | Service receives email, code, profile and session function. |
| 3 | repository.transaction | BEGIN and lock the same canonical email. |
| 4 | OtpRules.verify | Matching unexpired code marks the local challenge object consumed; no SQL write yet. |
| 5 | findAccount | No account found, so run the signup branch. |
| 6 | requireProfile, readPolicy, checkRegistrationAge | Read development 18–90 bounds; UTC date is 2026-12-19; Ana is 26 and eligible. |
| 7 | insertAccount | Insert generated UUID, verified-at instant, profile and policy version within this transaction. |
| 8 | session({ ...account, emailVerified: true }) | Sign the access token, persist session/refresh digest and validate the result. |
| 9 | consumeChallenge → COMMIT | Save consumption and account together. |
| 10 | Fastify resolves returned Promise | Send HTTP 200; the token below is illustrative placeholder text. |

```json
{
  "accessToken": "illustrative-signed-access-token",
  "expiresIn": 900,
  "tokenType": "Bearer"
}
```

With NA-A02, signed access credentials and a durable refresh family are now created. The response example above uses placeholder text rather than a usable token. Web transport also sets protected cookies; mobile transport receives refreshToken in JSON. A later verification for an existing account still needs a fresh valid OTP, but skips profile creation and age evaluation in the new-account branch. Supplied profile data does not update that existing account.

## Follow the failure branches

| Scenario | Where execution changes | What persists | HTTP outcome |
| --- | --- | --- | --- |
| Extra request property | assertProperties throws before handler | No OTP/account work | 400 Problem JSON |
| Request again at 12:00:20 | rules detect 40 seconds of cooldown | Original challenge remains; no message sent | 429; Retry-After: 40 |
| Delivery throws after issuance | coordinator catches delivery failure | Issued challenge and cooldown remain committed | 503 |
| Six digits with a wrong value | rules increment attempts; service saves count and returns undefined from callback | Attempt count commits; account not created | 401 after the transaction |
| Correct code but underage new profile | age rule rejects; service throws inside callback | Account insert/consumption do not commit | 403 |
| Session factory throws or returns invalid shape | service throws before consumeChallenge | New account insert rolls back; code remains unconsumed | Generic 503 |
| Reuse a successfully consumed code | rules reject consumed state | No new account or session work | 401 |
| Two verifications arrive together | second transaction waits for email lock | First consumes; second then reads consumed state | At most one succeeds |

The schema rejects a malformed code such as 'abc' before business verification, so it does not count as a stored wrong-code attempt. A correctly shaped but incorrect value such as '999999' reaches the attempt logic. The final permitted wrong attempt persists the exhausted count; future correct digits cannot bypass that limit.

For the underage case, the local challenge object may already say consumed=true. Rolling back does not reset that JavaScript object. Instead, the stored database row was never marked consumed; the next transaction reads a new object from that unchanged row. Distinguish changing an object from committing a database update.

## Practice explaining and changing the flow

First explain the two response layers aloud: issued/sent are internal decisions; accepted/token fields are HTTP responses. Then explain who owns the lock and why the route has no SQL.

Suggested exercises, not changes already implemented:

1. Locate the existing cooldown test and explain why 1501 milliseconds becomes Retry-After: 2. Math.ceil rounds upward so the client does not retry too early.
2. In a disposable test, send a correctly shaped wrong code and inspect the attempt count. Explain why throwing inside the transaction would erase the update.
3. Find the concurrent verification test. Explain why an in-process boolean would not protect two server processes, while the database lock does.
4. Plan a new profile field: update the OpenAPI contract, RegistrationProfile, runtime schema, service validation and, if persisted, a new migration/repository write. Add meaningful tests and update this lesson; do not edit an already applied migration to change existing databases.

Self-check answers: TypeScript helps developers before runtime; Fastify validates incoming JSON; business rules decide eligibility; the repository persists changes. A fake session response proves the local boundary ran, not that another API can authenticate its token.

## Troubleshoot and extend

### gRPC reports “No address added out of total 1 resolved”

This reports a listener bind failure; the message alone does not prove which cause applies. In the diagnosed local case, an earlier demo process still owned both 127.0.0.1:8101 (HTTP) and 127.0.0.1:9101 (gRPC). Starting a second demo failed while binding 9101. Confirm port ownership before stopping anything, then stop the existing demo with Ctrl+C in its terminal and run `pnpm run identity:demo` once. Changing database credentials or rerunning migrations does not resolve an occupied listener port.

### Migration succeeds but the NA-A02 demo fails

Migration checks database access and schema versions. Demo startup additionally needs signing files, issuer/audience/key ID, an exact HTTPS web origin, RPC TLS directory and the authorized Groups certificate fingerprint. A working database does not supply those settings automatically. Read the setting names in bootstrap.ts and sessions/configuration.ts beside config.example.env; keep their actual values in the ignored local environment file.

In the diagnosed local case, PostgreSQL connected and versions 1/2 plus both session tables existed, but all eight new NA-A02 settings were missing. The existing generated keys/certificates were reused and only missing settings were appended; database credentials and OTP secret were preserved. The local browser origin was set to the example https://localhost; use mobile transport for direct HTTP Postman testing. Restart the process after changing configuration because the running process keeps its startup environment.

Expected successful startup includes a listener at http://127.0.0.1:8101. Check /healthz for the process and /readyz for configured storage readiness. A listener message alone does not establish readiness. Do not regenerate keys just because settings are missing; changing signing keys invalidates outstanding access credentials.

### See a generated code with the VS Code debugger

The [debug configuration](../../../.vscode/launch.json) starts cli.ts with the demo argument. request: launch means VS Code creates the Node process. runtimeArgs loads tsx so Node can run TypeScript; envFile loads the root ignored configuration; cwd keeps relative paths rooted in the project. NODE_ENV=development keeps the fake provider guard explicit. No credential is stored in launch.json.

Stop a separately running demo first, then choose `Identity: fake mailbox debug` under Run and Debug and press F5. Set a breakpoint on the message-copy line in FakeOtpMailbox.send. A breakpoint pauses execution before that line. Send the OTP request from Postman, inspect the message variable and its code field in the debugger, then press F5 to resume. The OTP-request response may wait until you resume. Use the code in POST /v1/auth/otp/verify before its expiry. Time does not stop with the debugger, and the secret-bearing message must stay local.

| Symptom | Inspect |
| --- | --- |
| Setup command fails | Local env file exists, database is named circleup_identity, migration permissions and availability. |
| Startup refuses demo | NODE_ENV must not be production; secret must be 64 hex characters. |
| Code seems lost | Same secret/database after restart; fake messages disappear with process restart even though challenges persist. |
| Verify returns 401 | Actual mailbox code, expiry, previous consumption and failed-attempt limit. |
| Signup returns 403 | Trusted UTC date and stored age policy; DOB is not logged. |
| Other services reject an access token | Check issuer/audience/public-key and revocation integration; unrelated services are not wired automatically. |

Exercise: add an HTTP test proving an unknown profile property is rejected before the store is called. When adding a real session provider, identify which database writes must join the existing transaction. When adding an HTTP field, update OpenAPI, runtime schema, learning snippets and tests together.

Explain aloud: Why do we need both a TypeScript Body type and a runtime schema? What is the difference between reply.send and return from the store? Why does readiness return 503 without providers? Which step reads the server clock? Where does DOB stay private?

## Status and verified boundaries

The connected local implementation passed 90 focused cases on Node 22.14.0, including shared service probes and PostgreSQL acceptance. All 84 Identity-specific cases also passed on Node 24 in Docker, with a further 13-case database run against fresh PostgreSQL 16. Full local checks and the Node 24 image build passed. Real sessions and eligibility are now implemented locally; current NA-A02 evidence is in lesson 09. Production email, policy administration, hosted CI/rollout and Pavi's verified-contact agreement remain separate. [The contact proposal](../../../services/identity/VERIFIED_CONTACT.md) prepares review without claiming approval.


---

[Previous: Whole flow and changes](01-flow-and-changes.md) · [Course index](README.md) · [Next: OTP lifecycle](03-otp-lifecycle.md)
