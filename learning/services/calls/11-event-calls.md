# 11. Starting calls for events

Previous: [LiveKit webhooks](10-livekit-webhooks.md) · [Index](README.md) · Next: [Mobile call screen build gate](12-mobile-calls.md)

Events sometimes needs to start a call for a group. Calls exposes a private
gRPC method called `StartEventCall` for that request. **gRPC** is a way for
services to call typed methods over a network; it uses the shared
[`internal.proto`](../../../docs%20v2/internal.proto) contract. This lesson
covers the Calls side. Events now calls the method through its CU-059
[`startEventCall` HTTP endpoint](../../events/02-event-calls.md).

## The path

1. Events sends group, event and actor IDs, a retry key and an audio/video choice.
2. Calls checks the Events client certificate and validates the request shape.
3. Calls asks Groups whether the named person currently belongs to the group.
4. Calls uses the same `startCall` business logic as a call started in the web app.
5. The normal call-created event reaches the browser clients, which ring using
   the existing [ringing flow](09-ringing-and-decline.md).

Events names the person because it knows which event action was performed. A
current Groups membership check still protects the group boundary. The browser
does not start the event call directly.

## Before and after

| Before | After |
| --- | --- |
| Calls could be started through the member web API | Events can request a call through a private gRPC method |
| Calls checked the member and group before starting | The private path checks the Events certificate, then uses the same Groups membership and feature checks |
| Event callers had no Calls endpoint | Calls can be configured with the Events certificate and a private listener; Events client wiring is pending |

## Membership and reuse

From [control.ts](../../../services/calls/src/control.ts):

```ts
// Events is trusted to name the person, but Groups still decides if they belong.
const member = await requireMember(membership, groupId, userId, true);

const call = await startCall(pool, rooms, { userId, member }, {
  groupId,
  mode: request.video ? 'video' : 'audio',
  // The prefix keeps event retries apart from each other and from calls started in the app.
  key: `event:${eventId}:${request.idempotencyKey}`,
  requestId: randomUUID(),
});
```

`requireMember` returns the membership information needed by Calls policy. The
last `true` is the `needsFeatures` argument. In
[`membership.ts`](../../../services/calls/src/membership.ts), `requireMember`
first calls `membership.check`, then rejects inactive members and, when
`needsFeatures` is true, rejects groups without call features available. The
conditional expression `condition ? a : b` chooses video when `request.video`
is true and audio otherwise. `startCall` owns the database transaction, the
one-active-call rule and room creation, so event-started calls follow the same
rules as ordinary calls.

The function's request and return types make the asynchronous result explicit:

```ts
export interface StartEventCallRequest {
  groupId: string;
  eventId: string;
  actorId: string;
  idempotencyKey: string;
  video: boolean;
}

export function eventCallStarter(
  pool: Pool,
  rooms: LiveKit,
  membership: Membership,
) {
  return async (request: StartEventCallRequest): Promise<EventCall> => {
    const groupId = request.groupId.toLowerCase();
    const eventId = request.eventId.toLowerCase();
    const userId = request.actorId.toLowerCase();

    const member = await requireMember(membership, groupId, userId, true);
    const call = await startCall(pool, rooms, { userId, member }, {
      groupId,
      mode: request.video ? 'video' : 'audio',
      key: `event:${eventId}:${request.idempotencyKey}`,
      requestId: randomUUID(),
    });

    return {
      callId: call.id,
      expiresAtUnixMs: Date.parse(call.expiresAt),
    };
  };
}
```

`StartEventCallRequest` is an object with five named fields. `async` means the
function can wait for network or database work, and `await` pauses that function
until the work finishes. `Promise<EventCall>` says the function will eventually
produce an `EventCall`; a **Promise** is JavaScript's value for work that has
not finished yet. `pool: Pool` means the parameter is named `pool` and must be a
PostgreSQL connection pool. The type after the colon helps TypeScript catch
incorrect arguments before the code runs.

The prefixed retry key makes retries of one event request safe while keeping
them separate from keys used by the web API. Repeating the same event request
returns the existing call; reusing its key for different call input is an
idempotency conflict. The response contains the call ID and its expiration time
as Unix milliseconds.

## Private server and checks

`controlConfig()` returns no configuration if
`CALLS_CONTROL_EVENTS_FINGERPRINT` is unset. That leaves the listener off.
When set, the fingerprint must be a SHA-256 certificate fingerprint written as
32 hexadecimal byte pairs separated by colons. The listener defaults to port
9109. In local mode it binds only to `127.0.0.1`; otherwise it binds to
`0.0.0.0`.

The server requires a client certificate signed by the configured CA and then
compares its fingerprint with the one Events certificate. CA trust alone would
also permit another service certificate from that authority, so the exact
fingerprint check is important. Calls loads `ca.pem`, `cert.pem` and `key.pem`
from `CALLS_CONTROL_TLS_DIR` (default `/run/tls`). Local setup creates a
dedicated Events certificate and provides its fingerprint and certificate
directory to the two services.

Before database or Groups work, Calls requires all three IDs to match UUID
shape and the idempotency key to contain 16 through 512 characters. The
`validRequest` function performs these cheap checks at the private boundary.
Here is the request check and the start of the gRPC handler:

```ts
function validRequest(request: StartEventCallRequest): boolean {
  const { groupId, eventId, actorId, idempotencyKey } = request;

  return [groupId, eventId, actorId].every(id => uuid.test(id)) &&
    idempotencyKey.length >= 16 &&
    idempotencyKey.length <= 512;
}

StartEventCall: async (call, done) => {
  if (!fromEvents(call)) {
    return done({ code: grpc.status.PERMISSION_DENIED, message: 'SERVICE_NOT_ALLOWED' });
  }

  if (!validRequest(call.request)) {
    return done({ code: grpc.status.INVALID_ARGUMENT, message: 'INVALID_REQUEST' });
  }

  try {
    done(null, await start(call.request));
  } catch (error) {
    done(rpcError(error));
  }
},
```

`const { ... } = request` copies the named properties into local variables.
`every` returns true only when each ID passes the UUID regular expression. The
`&&` operator means every condition must be true. The handler checks identity
first, then input, so invalid callers cannot make Calls query Groups or the
database. `await start(...)` waits for the call starter and passes its result to
the gRPC callback; `try` and `catch` turn thrown errors into safe status codes.

The certificate identity check is:

```ts
function fromEvents(call: grpc.ServerUnaryCall<StartEventCallRequest, EventCall>): boolean {
  const presented = call.getAuthContext().sslPeerCertificate?.fingerprint256;

  return presented?.toUpperCase() === config.eventsFingerprint.toUpperCase();
}
```

The type between `<` and `>` names the gRPC request and response types. The
`?.` operator reads the fingerprint only when a peer certificate exists;
otherwise the value is missing and the comparison fails. Uppercasing both
values makes the hex comparison independent of letter case.

The gRPC reply mapping is:

| Problem | gRPC status |
| --- | --- |
| Certificate rejected or actor is not a group member | `PERMISSION_DENIED` |
| Bad UUID or retry key length | `INVALID_ARGUMENT` |
| Group not found | `NOT_FOUND` |
| Group already has a call | `ALREADY_EXISTS` |
| Same retry key with different input | `FAILED_PRECONDITION` |
| Database, Groups or LiveKit unavailable | `UNAVAILABLE` |

Unexpected error text is hidden and reported as `DEPENDENCY_UNAVAILABLE`, so
internal details do not cross the service boundary.

The permission reply applies to a trusted CA's certificate with the wrong
fingerprint. A missing certificate or an untrusted CA fails the TLS connection
before the handler can return an application status.

## Calls lifecycle wiring

In [routes.ts](../../../services/calls/src/routes.ts), Calls creates one
database pool, LiveKit client and Groups membership client, then passes those
same dependencies to `eventCallStarter`. The relevant Fastify hooks are:

```ts
app.addHook('onReady', async () => {
  if (control) controlServer = await startControl(
    eventCallStarter(pool, rooms, membership),
    control,
  );
});

app.addHook('onClose', async () => {
  controlServer?.close();
  clearInterval(timer);
  await running;
  membership.close();
  await pool.end();
});
```

Fastify runs `onReady` before serving requests, so the private listener is
ready with the rest of Calls. The `if (control)` condition skips startup when
the fingerprint setting is absent. During shutdown, the optional call
`controlServer?.close()` closes the listener only if it was started; this
happens before the shared Groups client and database pool are closed. `await`
keeps shutdown ordered while in-flight work finishes.

The key settings are:

| Setting | Meaning | Default |
| --- | --- | --- |
| `CALLS_CONTROL_EVENTS_FINGERPRINT` | Exact allowed Events certificate fingerprint; also acts as the enable switch | unset, listener off |
| `CALLS_CONTROL_PORT` | Private gRPC port | `9109` |
| `CALLS_CONTROL_TLS_DIR` | Directory containing CA, Calls certificate and key | `/run/tls` |

In local development, `scripts/local/providers.ts` picks a free port and
returns `callsControl` with the target and Events TLS directory for the Events
provider. Deployment must mount the Calls server TLS files and configure the
fingerprint from the matching Events certificate.

## Tests and limits

[`calls-control.test.ts`](../../../tests/calls-control.test.ts) checks that the
right certificate succeeds, other callers fail, malformed requests are
rejected, configuration can be disabled and errors map to the documented gRPC
statuses. [`calls-control-db.test.ts`](../../../tests/calls-control-db.test.ts)
checks outsider rejection, retry behavior, simultaneous starts and LiveKit
failure against PostgreSQL. These tests exercise the private service boundary
and the existing start-call implementation.

Run the focused checks with a disposable PostgreSQL database in `CALLS_TEST_URL`:

```powershell
pnpm exec vitest run tests/calls-control.test.ts tests/calls-control-db.test.ts tests/calls-db.test.ts --maxWorkers=1
```

Without that variable, the two database suites are skipped. On 24 Dec 2026,
the focused run passed all 15 control, 6 control database and 17 existing call
database tests. Room behavior in the control database suite uses a fake LiveKit
client; it checks rollback and retry rules, not real media transport.

The existing `calls-web.test.ts` also passed on 24 Dec 2026 with two isolated
Chrome browser contexts, real services and LiveKit, and fake camera/microphone
devices. It checked ringing, decline, answer/join, received audio, mute, leave
and end. The test now gives the owner the explicit name its video assertion
expects and lets the extra guest tab restore its existing cookie session.
This run used generated accounts, rather than the named Nandha/Pavi accounts.

Keep the persistent local app stopped during this isolated browser test: its
webhook receiver uses another database and can remove the test's participants.
The runner needs the database/Valkey/LiveKit settings described in
[lesson 07](07-tests-limits-interview.md), with the service-required database
names, plus `CALLS_WEB_TEST=1`. Proxy warnings from the unused default gateway
were present; the direct-service call assertions passed.

`pnpm check` passed on the same day: lint, server/mobile type checks, contracts,
456 tests (201 optional integration tests skipped) and both production builds.
The Calls database and browser suites above were run separately with their
required dependencies enabled. The first full run hit the expense worker's
10-second startup timeout; its isolated rerun passed. The successful full rerun
limited Vitest to one worker to reduce contention on this computer:

```powershell
$env:VITEST_MAX_THREADS = '1'
$env:VITEST_MIN_THREADS = '1'
$env:VITEST_MAX_FORKS = '1'
$env:VITEST_MIN_FORKS = '1'
pnpm check
```

The web build still reports its existing large LiveKit bundle warning. No
database migration is needed for this listener; deploying it requires the TLS
settings above. Keep the listener off until Events has its certificate and
caller configuration ready. The caller implementation is now available; each
deployment still needs the matching Events settings and certificate.

The control method and Events caller are implemented. Events authorizes the
signed-in member and verifies that the event belongs to the requested group
before calling this listener. The public endpoint accepts audio/video mode and
a retry key, returning `callId` and ISO `expiresAt`; it reuses the prefixed retry
receipt described above. See [Events lesson 02](../../events/02-event-calls.md)
for configuration, error translation and gateway/browser verification. The
CU-122 Start call button, notifications and reminders remain Niviya's work.

Mobile has no call screen yet. This change reuses web ringing; it does not add
native phone ringing or prove behavior on real microphones, cameras or phones.

Exercise: If a person leaves the group after an event is created but before
Events starts a call, which service rejects the request, and why?

Interview questions:

- Why check the exact client certificate after validating it against a CA?
- Why reuse `startCall` for an event request?
- What makes retrying the same event request safe?
