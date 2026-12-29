# 08 · Join eligibility: private RPC, timezones and DOB

[Previous: Sessions and tokens](07-sessions-and-tokens.md) · [Course index](README.md) · [Next: Verification and limitations](09-verification-and-handoff.md)

**Study goal:** Explain IANA dates, private DOB and the authorized RPC caller. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


## Understand policy ownership first

Registration uses Identity's global UTC policy. Joining uses Groups' requested age bounds, version and IANA policy timezone. These are independent decisions. A country may have several zones, so region IN does not automatically select a cutoff. Groups' configured policy chooses the zone; the trusted server clock supplies the instant.

At 2026-12-19T20:00:00Z, UTC's date is December 19, while Asia/Kolkata's date is December 20. A person born 2008-12-20 is still 17 under the first date and 18 under the second. Identity reads DOB privately and returns a boolean, never the birthday or age. Missing accounts are denied.

```text
Groups locks membership/capacity transaction
 → actual gRPC client sends userId + version + age bounds + zone
 → Identity mTLS validates CA and pins authorized Groups certificate
 → validate request → derive policy date → read private DOB → age rule
 → { eligible, policyVersion }
 → Groups checks version and either continues or rolls back
```

Read [lesson 00](00-reading-typescript.md) for callbacks/types and [lesson 05](05-registration-age-policy.md) for the shared calendar calculation.

## Account region for a new circle

Before this extension, Groups saved every new circle with region `IN`. It now calls
`GetAccountRegion` on the same private Eligibility service before saving a normal or
roster-created circle. Existing circles keep their saved region. Deploy Identity before
Groups so the new method exists when Groups starts calling it.

The implementation is in [server.ts](../../../services/identity/src/eligibility/server.ts),
[service.ts](../../../services/identity/src/eligibility/service.ts) and
[repository.ts](../../../services/identity/src/eligibility/repository.ts).

```ts
async region(userId: string): Promise<string | undefined> {
  if (!this.accounts.findRegion) throw new Error('Region lookup unavailable');

  return this.accounts.findRegion(userId);
}
```

`async` makes the function return a promise: a value that arrives after the database
operation finishes. `string | undefined` means the result is either region text or no
account. `findRegion?` on the repository interface is optional so older age-only test
adapters remain usable; a region request refuses an adapter without that lookup.

The repository runs `SELECT region FROM identity.accounts WHERE id=$1`, passing the
account id separately as `$1`. The RPC validates that id and checks the calling Groups
certificate before accessing the repository. It returns only `{ region: 'GB' }`, never
the full account. Missing accounts return `NOT_FOUND`; database failures return the safe
message `Region unavailable` with `UNAVAILABLE`.

Groups validates the reply with `/^[A-Z]{2}$/` and maps missing, malformed or failed
answers to HTTP 503. For example, account region `GB` becomes the new circle's region
`GB`; an offline Identity creates no circle. There is no fallback to a guessed country.
The client has a 1.2-second deadline. This is an account registration region, not a GPS
location or a timezone; it does not change the age calculation described below.

Verification: the region client tests cover valid, missing, malformed and unavailable
answers. The TLS RPC test covers Groups access, refusal of another workload, invalid
ids, unknown accounts and safe dependency errors. These use an in-memory account
adapter; they do not verify the PostgreSQL query or migration deployment.

Run `node node_modules/vitest/vitest.mjs run services/groups/src/eligibility.test.ts tests/identity-eligibility-rpc.test.ts`.

## eligibility/service.ts

Separate input validation, timezone selection and age rules from SQL and RPC transport.

[Open source](../../../services/identity/src/eligibility/service.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
import type { EligibilityAccounts } from './repository.js';

import { checkRegistrationAge } from '../registration-age-policy.js';

export interface EligibilityRequest {
  userId: string;
  policyVersion: string;
  minimumAge: number;
  maximumAge: number;
  scopeTimeZone: string;
}
```

EligibilityRequest mirrors the proto camelCase mapping: account ID, Groups policy version, inclusive lower/upper bounds and policy IANA timezone. EligibilityInputError marks invalid caller input for the transport to map to INVALID_ARGUMENT.

### policyDate

```ts
/** Select year/month/day in the requested zone without relying on the machine's timezone. */
export function policyDate(instant: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const component = (name: string) => parts.find((part) => part.type === name)!.value;

  return `${component('year').padStart(4, '0')}-${component('month')}-${component('day')}`;
}
```

Intl.DateTimeFormat converts the trusted instant into calendar components in timeZone. Explicit Gregorian calendar and Latin digits keep output predictable. formatToParts returns objects such as { type: year, value: 2026 }. The small component callback selects each value; padStart keeps the year four digits. The template literal constructs YYYY-MM-DD without relying on locale ordering. This selects a date, not a stored timezone for the person.

### constructor

```ts
/** Receive the private account lookup and trusted clock; DOB never leaves this service. */
  constructor(
    private readonly accounts: EligibilityAccounts,
    private readonly now: () => number = Date.now,
  ) { }
```

Receive an account lookup interface and optional clock. No connection is created here. This lets tests supply a known DOB without touching SQL, while the actual adapter reads only Identity's database.

### check

```ts
/** Apply Groups' policy and echo its version; registration policy is a separate decision. */
  async check(request: EligibilityRequest): Promise<{ eligible: boolean; policyVersion: string }> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.userId) ||
      !/^v[1-9][0-9]{0,18}$/.test(request.policyVersion) ||
      !Number.isSafeInteger(request.minimumAge) || !Number.isSafeInteger(request.maximumAge) ||
      request.minimumAge < 1 || request.maximumAge < request.minimumAge ||
      request.maximumAge > 0xffffffff ||
      typeof request.scopeTimeZone !== 'string' || !request.scopeTimeZone ||
      request.scopeTimeZone.length > 100 || /^[+-]/.test(request.scopeTimeZone)) {
      throw new EligibilityInputError('Invalid eligibility request');
    }

    let today: string;
    try {
      today = policyDate(this.now(), request.scopeTimeZone);
    } catch {
      throw new EligibilityInputError('Invalid policy timezone');
    }

    const birthDate = await this.accounts.findBirthDate(request.userId);
    const eligible = birthDate ? checkRegistrationAge(birthDate, today, {
      registrationAgeMin: request.minimumAge,
      registrationAgeMax: request.maximumAge,
    }).eligible : false;

    return { eligible, policyVersion: request.policyVersion };
  }
```

1. Validate UUID, version such as v2, whole-number positive bounds, ordering and zone string limits. Regex test checks text shape; Number.isSafeInteger rejects fractional/missing bounds.
2. Convert the trusted current instant to the requested policy date. Invalid zones become EligibilityInputError. Do not choose a zone from region/country automatically.
3. Ask the account adapter for DOB. Missing account means eligible=false.
4. Reuse the calendar age function with Groups' bounds and the zoned date. Bounds are inclusive; the existing February 29 rule advances age on March 1 in non-leap years.
5. Return only eligible and the requested policyVersion. This version is Groups' policy revision, not Identity's registration-policy version. DOB and calculated age never enter the result.

## eligibility/repository.ts

This adapter owns private DOB SQL and a short per-transaction database statement limit.

[Open source](../../../services/identity/src/eligibility/repository.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
import type { Pool } from 'pg';

export interface EligibilityAccounts {
  findBirthDate(accountId: string): Promise<string | undefined>;
}
```

Imports bring in runtime tools or type descriptions. `import type` disappears at compilation. Interfaces describe required fields; they do not create data, validate HTTP JSON or create database tables. See lesson 00 for syntax.

### constructor

```ts
/** Share Identity's pool; a lookup reserves and releases its own connection. */
  constructor(private readonly pool: Pool) { }
```

Store Identity's shared pool; connect is called only when performing a lookup.

### findBirthDate

```ts
/** Read DATE as text so a machine timezone cannot shift the birthday. */
  async findBirthDate(accountId: string): Promise<string | undefined> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      // SET LOCAL lasts for this transaction only; pooled connections keep their normal defaults.
      await client.query('SET LOCAL statement_timeout = 800');
      const account = (await client.query<{ dateOfBirth: string }>(
        'SELECT date_of_birth::text AS "dateOfBirth" FROM identity.accounts WHERE id=$1',
        [accountId],
      )).rows[0];
      await client.query('COMMIT');
      return account?.dateOfBirth;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
```

Reserve one connection, BEGIN, then SET LOCAL statement_timeout=800 milliseconds. SET LOCAL is transaction-scoped so the pooled connection does not retain this shortened limit for unrelated work. Select DOB cast to text using the UUID parameter. COMMIT returns the row's date or undefined; SQL errors roll back and propagate to the safe RPC mapper. finally always releases the connection. Pool acquisition still has its separate five-second limit; the caller can time out at 1.2 seconds first. The current implementation checks RPC cancellation before/after lookup but does not cancel an in-flight pool acquisition.

## eligibility/server.ts

The transport loads the shared proto, authenticates the caller and converts service results/errors into gRPC responses.

[Open source](../../../services/identity/src/eligibility/server.ts). Keep it beside this lesson.

### Imports and data shapes

```ts
import * as grpc from '@grpc/grpc-js';

import { loadSync } from '@grpc/proto-loader';

import { EligibilityInputError, type EligibilityRequest, type EligibilityService } from './service.js';

export interface EligibilityListenerOptions {
  host: string;
  port: number;
  credentials: grpc.ServerCredentials;
  allowedClientFingerprint?: string;
  localTest?: boolean;
}
```

Listener options specify bind host/port, gRPC server credentials and the authorized Groups leaf fingerprint. localTest is an explicit non-production loopback fixture flag, not a production TLS bypass. A TypeScript interface alone cannot prove credentials were supplied correctly; bootstrap supplies CA-validating mTLS server credentials.

### eligibilityDefinition

```ts
/** Use the shared camelCase proto mapping expected by Groups. */
export function eligibilityDefinition(): grpc.ServiceDefinition {
  return loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.EligibilityService'
  ] as grpc.ServiceDefinition;
}
```

loadSync reads docs v2/internal.proto. The full package/service name selects EligibilityService. The cast tells TypeScript its expected runtime shape; proto loading actually supplies the service methods. The same file is copied into the Docker runtime.

### startEligibility

```ts
/** Require authenticated Groups transport; plaintext is limited to explicit loopback tests. */
export async function startEligibility(service: EligibilityService, options: EligibilityListenerOptions) {
  if (options.localTest) {
    if (process.env.NODE_ENV === 'production' || options.host !== '127.0.0.1') {
      throw new Error('Insecure eligibility fixtures require non-production loopback');
    }
  } else if (!options.allowedClientFingerprint ||
    !/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i.test(options.allowedClientFingerprint)) {
    throw new Error('Groups client certificate fingerprint required');
  }

  const server = new grpc.Server();
  server.addService(eligibilityDefinition(), {
    /** Check workload identity before accessing an account, then map only safe RPC errors. */
    CheckJoinEligibility: async (
      call: grpc.ServerUnaryCall<EligibilityRequest, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const auth = call.getAuthContext();
      const authorized = options.localTest || (
        auth.transportSecurityType === 'ssl' &&
        auth.sslPeerCertificate?.fingerprint256 === options.allowedClientFingerprint?.toUpperCase()
      );

      if (!authorized) {
        done({ code: grpc.status.PERMISSION_DENIED, message: 'Service is not authorized' });
        return;
      }
      if (call.cancelled || Number(call.getDeadline()) <= Date.now()) {
        done({ code: grpc.status.DEADLINE_EXCEEDED, message: 'Eligibility deadline exceeded' });
        return;
      }

      try {
        const decision = await service.check(call.request);
        if (!call.cancelled) done(null, decision);
      } catch (error) {
        if (!call.cancelled) done({
          code: error instanceof EligibilityInputError ? grpc.status.INVALID_ARGUMENT : grpc.status.UNAVAILABLE,
          message: error instanceof EligibilityInputError ? 'Invalid eligibility request' : 'Eligibility unavailable',
        });
      }
    },
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(`${options.host}:${options.port}`, options.credentials, (error, bound) => {
      if (error) reject(error);
      else resolve(bound);
    });
  });

  return { server, port };
}
```

First guard fixture mode: plaintext fixtures can bind only loopback outside production. Normal calls require a Groups fingerprint. Create the gRPC server and attach CheckJoinEligibility. The nested handler reads the TLS auth context; a valid CA certificate alone is insufficient, because its SHA-256 fingerprint must equal the configured Groups leaf. Another trusted workload receives PERMISSION_DENIED before private lookup. Check deadline/cancellation before work. Await the service; return only a completed decision if the call is still active. Map invalid input to INVALID_ARGUMENT and other failures to generic UNAVAILABLE, without raw SQL messages. Finally bindAsync starts the listener; a Promise converts its callback to awaitable startup and returns the bound port. Bootstrap uses 9101; tests use port 0 for an available ephemeral port.

## Run and extend

The local setup command creates separate serverAuth Identity and clientAuth Groups certificates from a disposable local CA. Configure Identity with the Groups leaf fingerprint; configure Groups with its own client key/certificate/CA and target localhost:9101. Do not use the gateway's server-only Groups certificate as a client identity. Never disable certificate validation to make integration pass. See [setup](../../../services/identity/README.md#na-a02-setup-and-operations).

The actual merged [Groups client](../../../services/groups/src/eligibility.ts) sends a v-prefixed revision and a 1.2-second deadline. Tests connect that client to this Identity listener using disposable mTLS certificates and real PostgreSQL. Fixture user IDs must match actual Identity account IDs; a synthetic number in a UI is not automatically a persisted Identity UUID. Current Groups demo REST authentication is not replaced by these RPC changes.

To introduce a new eligibility condition, add the rule in service.ts, private reads in repository.ts and tests before changing the proto. A new response field requires producer/consumer contract agreement. To rotate the Groups certificate, update the configured fingerprint deliberately; this version pins one leaf rather than supporting overlap automatically.

## Practice and evidence

Explain why converting DOB to a machine-local Date is unnecessary, why echoing Groups' policyVersion is correct and why a certificate from the same CA can still be unauthorized. Trace an invalid timezone, missing account and database failure to their outcomes. Explain why a caller deadline bounds the caller's wait but does not automatically cancel PostgreSQL work.

Unit cases verify inclusive bounds and different zones around midnight. The existing age suite covers calendar/leap-day semantics. Integration tests prove actual Groups-client allow/deny/missing-account decisions, mTLS workload rejection and invalid-input status mapping. The RPC fixture test covers safe dependency errors and caller deadline behavior. These tests are distinct from a full multi-service invitation UI deployment; final command evidence is in [lesson 09](09-verification-and-handoff.md).


---

[Previous: Sessions and tokens](07-sessions-and-tokens.md) · [Course index](README.md) · [Next: Verification and limitations](09-verification-and-handoff.md)
