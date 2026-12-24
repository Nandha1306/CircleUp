# 02. Start a circle call from an event

Previous: [Create an event and answer it](01-events.md) · [Index](README.md)

CU-059 (call part) connects Events to the existing Calls service. Niviya agreed
to this endpoint and retains Notify everyone, reminders and the CU-122 event
screens. This lesson describes the implemented backend, not a new screen button.

## Before and after

| Before | After |
| --- | --- |
| Calls exposes private `StartEventCall`; Events has no caller | Events calls it through an authenticated HTTP endpoint |
| Events Swagger shows create, list, detail and RSVP | It also exposes the event call operation |
| App calls already publish ringing events | Event calls reuse those same Calls events and web ringing bars |

The path is browser → APISIX → Events (8110) → private Calls gRPC (9109 by
default) → Groups membership check → existing call transaction and LiveKit room
→ Calls outbox → Realtime → open browsers. **gRPC** is a typed service-to-service
network protocol. **mTLS**, or mutual TLS, makes both ends prove their identity
with certificates. The browser uses its member login; Events uses its service
certificate when it contacts Calls.

## Public contract

[`openapi.json`](../../docs%20v2/openapi.json) defines operation `startEventCall`:

```http
POST /v1/groups/{groupId}/events/{eventId}/call
Authorization: Bearer <member access token>
Idempotency-Key: <16 to 512 characters>
Content-Type: application/json

{"mode":"audio"}
```

`mode` must be `audio` or `video`. No other body fields are accepted. HTTP 201
returns `{ "callId": "<UUID>", "expiresAt": "<UTC date-time>" }`. Use the same
key and body to retry an uncertain result; use a new key for a new call attempt.
Keep access tokens in memory, rather than saving them in shared API workspaces.

The contract path omits `/v1` because its server base supplies that prefix.
Its `x-upstream-port: 8110` sends this operation to Events. APISIX builds its
routes from the contract, so there is no separate gateway route to maintain.

## Check identity and event ownership first

From [`routes.ts`](../../services/events/src/routes.ts):

```ts
const validCall = ajv.compile<{ mode: 'audio' | 'video' }>(schemas.CallInput);
```

`{ mode: 'audio' | 'video' }` is a TypeScript object type. The `|` means either
literal string is allowed. The type argument between `<` and `>` tells AJV's
TypeScript definitions what a successful check proves. AJV is the existing JSON
schema validator: unlike TypeScript types, it checks the actual incoming JSON
at runtime. Reusing `CallInput` keeps HTTP validation aligned with the contract.

```ts
const { groupId, eventId, userId } = await authorize(request);
const key = request.headers['idempotency-key'];
const input = request.body;

if (typeof key !== 'string' || key.length < 16 || key.length > 512 ||
    !validCall(input)) {
  throw Error('invalid_input');
}

// Calls does not store events, so Events verifies this pair before crossing the service boundary.
await repository.get(groupId, eventId);

if (!calls) throw Error('calls_unavailable');

const call = await calls.start({
  groupId,
  eventId,
  actorId: userId,
  idempotencyKey: key,
  video: input.mode === 'video',
});

return reply.code(201).send(call);
```

`await` waits for a Promise, which represents work that has not finished yet.
The order matters: `authorize` gets the signed-in user and rechecks current
group membership; body validation rejects malformed input; `repository.get`
proves that this event belongs to this group. Only then may Events ask Calls to
start anything. A member of group A cannot use an event from group B. A removed
member cannot replay an earlier successful request to regain access.

Destructuring (`const { groupId, ... } = ...`) gives local names to properties.
Inside the request object, `groupId` is shorthand for `groupId: groupId`.
`actorId: userId` uses a different property name because the internal contract
calls the acting member `actorId`. That value comes from verified login, never
from a caller-supplied JSON field. `input.mode === 'video'` produces the boolean
expected by gRPC: `false` means audio, `true` means video.

For example, Nandha requests event E in group G with key K and audio mode.
Events sends G, E, Nandha's user ID, K and `video: false`. Calls checks membership
again and uses `event:E:K` as its retry key. Repeating the same request returns
the same call ID and expiration. Changing the mode with that key is a conflict.
The existing Calls transaction controls concurrent starts and room rollback;
Events does not create a second call table or a second idempotency store.

## Private client and safe replies

[`calls.ts`](../../services/events/src/calls.ts) follows the existing Groups
client. Its constructor loads the CA, Events certificate and private key. `start`
uses the shared protobuf method, with a 1500 ms deadline:

```ts
this.client.makeUnaryRequest(
  this.method.path,
  this.method.requestSerialize,
  this.method.responseDeserialize,
  request,
  { deadline: Date.now() + 1500 },
```

The serializer converts the request object to protobuf bytes; the deserializer
turns the reply back into an object. The deadline bounds how long one HTTP
request waits. A timeout does not prove that Calls did no work: retry with the
same key to recover an already-created call. `close()` releases the gRPC channel
when Events shuts down.

The client converts protobuf's integer expiration to a JavaScript number, checks
that it is a safe integer and a representable date, then produces ISO text:

```ts
const expiresAtUnixMs = Number(result.expiresAtUnixMs.toString());

if (!Number.isSafeInteger(expiresAtUnixMs)) return reject(Error('calls_unavailable'));

const expiresAt = new Date(expiresAtUnixMs);

if (!Number.isFinite(expiresAt.getTime())) return reject(Error('calls_unavailable'));

resolve({ callId: result.callId, expiresAt: expiresAt.toISOString() });
```

`resolve` completes the Promise successfully; `reject` completes it with an
error. Events maps those errors to its existing problem response format:

| Calls response | HTTP response |
| --- | --- |
| `ALREADY_EXISTS` | 409 `CALL_ALREADY_ACTIVE` |
| `FAILED_PRECONDITION` | 409 `IDEMPOTENCY_CONFLICT` |
| `PERMISSION_DENIED` | 403 `ACCESS_DENIED` |
| `PERMISSION_DENIED` with `SERVICE_NOT_ALLOWED` | 503 `DEPENDENCY_UNAVAILABLE` |
| `NOT_FOUND` | 404 `GROUP_NOT_FOUND` |
| Other failures, deadline, transport failure | 503 `DEPENDENCY_UNAVAILABLE` |

The special certificate failure is a deployment problem, so the member gets
503 rather than being told their own account lacks access. Events itself
returns 400 `INVALID_INPUT`, 401 for missing/invalid login and 404
`EVENT_NOT_FOUND` for an absent event in the requested group.

## Configuration and shutdown

[`server.ts`](../../services/events/src/server.ts) accepts these optional settings:

| Setting | Meaning / default |
| --- | --- |
| `EVENTS_CALLS_GRPC_ADDRESS` | Private Calls address, for example `calls:9109`; unset disables this integration |
| `EVENTS_CALLS_CA_FILE` | Calls CA certificate; `/run/tls/ca.pem` |
| `EVENTS_CALLS_CERT_FILE` | Events client certificate; `/run/tls/cert.pem` |
| `EVENTS_CALLS_KEY_FILE` | Events private key; `/run/tls/key.pem` |

Calls must also set `CALLS_CONTROL_EVENTS_FINGERPRINT` to the exact SHA-256
fingerprint of that Events client certificate. Trusting the CA alone is not
enough. See [Calls lesson 11](../services/calls/11-event-calls.md).

Missing or unusable Calls settings leave event creation, list, detail and RSVP
available. A valid call request then receives 503. Calls is deliberately absent
from Events readiness: a Calls outage should not take all event operations
offline. An existing event is still checked before that 503 is returned.

[`app.mts`](../../scripts/local/app.mts) builds the client from the already
returned `providers.callsControl.target` and `.tlsDirectory`. Those files
contain the dedicated local Events certificate. Its shutdown hook closes both
private clients before the Events pool closes. There is no database migration.

## Verification and troubleshooting

Run `pnpm contracts` after changing the API. The focused client/route tests use
controlled dependencies to check reply mapping and access boundaries:

```powershell
pnpm exec vitest run tests/events-calls.test.ts tests/events-call-routes.test.ts --maxWorkers=1
```

The client tests use a real private TLS listener with controlled outcomes; the
route tests mock member authentication, membership, event reads and Calls.
Actual login and database behavior are covered by the gateway/browser runs. The
extended [`events-live.ts`](../../tests/acceptance/events-live.ts) uses real
services through APISIX to check event creation, call start, retry identity,
active-call lookup and outsider denial. Run it with the launcher stopped:

```powershell
$env:CU058_ACCEPTANCE = '1'
$env:NODE_ENV = 'test'
pnpm local:up
Remove-Item Env:CU058_ACCEPTANCE, Env:NODE_ENV
```

For named-account browser acceptance, start the normal local launcher, wait for
`LOCAL_APP_READY`, then run:

```powershell
node --import tsx tests/acceptance/event-call-browser.ts
```

That script uses Nandha/Pavi's seeded local accounts in separate Chrome contexts
and fake media devices. It executes the call operation in `/docs`, repeats it
through the gateway, observes Pavi's ringing bar, joins both browsers and ends
only its own call. End an existing demo-circle call before running it.

Use `http://localhost:5173` for browser sign-in, matching the launcher's allowed
origin. The fixture mailbox is at `http://localhost:5175`; production never
uses this mailbox or these seeded accounts. A 503 warrants checking the private
address, mounted certificate files, exact fingerprint and dependency logs.
A 409 requires either the original retry payload or ending the existing call.

Verified locally on 24 Dec 2026: contract validation accepted 83 paths and 22
event examples; all 7 client and 11 route tests passed. The named Nandha/Pavi
browser script passed using Swagger, identical retry/active IDs, Pavi's ringing
bar and two joined browsers. Its media devices were synthetic.

The gateway acceptance run completed all assertions, including outsider 403,
cross-group event 404 and missing-key/bad-mode 400. Its launcher then exited 1
with `Provider cleanup failed`, so this is **not** a clean whole-command pass.
That aggregate error comes from the shared local provider shutdown; its root
cause is not established here. The test now restores global fetch even if call
cleanup fails, and preserves native HTTP fetch for local LiveKit instead of
sending its room request through the private-services HTTPS helper. Earlier
runs exposed those test-fixture issues; they were corrected before the passing
assertions. The browser call was ended successfully by its own acceptance run.

The final `pnpm check` passed lint, server/mobile type checks, contract checks,
483 tests (206 optional integration tests skipped) and both production builds.
Its first attempt found typing mistakes in the new route-test helper; those
were corrected before the successful run. Vitest used one worker by setting
`VITEST_MAX_THREADS`, `VITEST_MIN_THREADS`, `VITEST_MAX_FORKS` and
`VITEST_MIN_FORKS` to `1`, as in the Calls guide. The web build retains the
existing large LiveKit bundle warning. The normal local app was restored and
reported `LOCAL_APP_READY` after acceptance testing.

## Limits and extension

This endpoint starts a call on a member's explicit request. It does not schedule
a call for the event's start time, send reminders or Notify everyone. Ringing
reaches signed-in, open web clients through the existing Calls flow. Native
phone ringing, push delivery and real-device media are not added here.

CU-122's Start call button will invoke this same contract; it remains Niviya's
work. Her unmerged CU-059/CU-142 backend changes need reconciliation against
this branch's small Events route/client/configuration changes. No event screen
or reminder code was changed to implement this endpoint.

Exercise: change audio to video while reusing the same key. Why is a 409 safer
than silently changing the existing room?

Interview questions: Why must Events check event ownership when Calls already
checks membership? Why does a timeout require a retry key? Why should a Calls
outage leave RSVP available?
