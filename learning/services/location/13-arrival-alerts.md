# 13 · Arrival alerts: consent, proximity and inbox handoff

Previous: [12 · Location policy invalidation](../realtime/12-policy-invalidation.md)

Next: [Notifications learning path](../../notifications/README.md)

README: [Location learning index](README.md)

**APP-US-024 status: Partially implemented.** The Location event-status RPC and
method-specific mTLS authorization work locally. Production Notifications wiring,
trusted Identity account status and device acceptance remain pending.

## Before and after

Before this change, a timed Location share only sent its latest position to the
group snapshot. Now a member using the web or mobile implementation can
optionally consent to one alert for a saved pin that is current and in the same
group.

The flow is:

1. The member selects a saved pin and separately confirms arrival-alert consent.
   The screen names the pin and explains that only other currently eligible
   members may receive an in-app notice, except members who muted the group.
2. The API checks that the pin has not expired, belongs to this group, and was
   created by a member who still has active group access. It copies the pin's
   coordinates and label to the Location-owned alert row.
3. Each point update locks the share. Location evaluates only a non-future point
   at most 60 seconds old, with reported GPS accuracy at most 50m. The measured
   great-circle distance plus that accuracy must be at most 100m.
4. The same transaction marks the alert reached and inserts one metadata-only
   `location.arrival` event into `location_event_outbox`. The event does not
   contain a destination, latitude, longitude or accuracy.
5. A local/testable Notifications handoff helper can enumerate active eligible
   members through Groups, exclude the arriving member, check current eligibility
   before insertion, respect muted groups and insert only inbox rows.

```text
Before: point -> latest Location snapshot
After:  point -> locked share -> consented fixed pin snapshot
        -> freshness/accuracy/distance check -> one transactional event
        -> Location current-status RPC -> (future Notifications adapter)
          membership/account checks -> preferences -> inbox
```

Readiness tests now cover two additional boundaries. Before these tests, the
fanout helper was only exercised with mocked callbacks. Now the test suite also
starts both private RPC servers and connects the existing Notifications Groups
client across mTLS, while keeping account state and Groups query rows explicit
fixtures. Separate disposable-PostgreSQL tests verify the actual Location
validity query and inbox insertion behavior. This remains test readiness only:
Notifications still has no production consumer, and Identity still has no
account-status RPC. Replace the account fixture only when that trusted contract
and implementation are available; connect the helper to production only when
the consumer is implemented and its workload certificate is provisioned.

## Stop an active share before logout

Before this change, logout revoked the member session and cleared its access
credential before React unmounted `LiveLocation`. The unmount cleanup still tried
to send the authenticated Location DELETE, but the revoked token could no longer
authorize it. The server share therefore remained until its normal expiry.

`MemberSession` now lets a client register asynchronous work that must finish
before logout revokes the session. It keeps these callbacks in a `Set`, which
prevents registering the same function twice. The returned function unregisters
that callback when its screen unmounts. A callback is a function passed to
another function. Here `() => Promise<void>` means no inputs and asynchronous
completion with no returned value. The final `: () => void` means this method
returns a second function, used to unregister the callback:

```ts
onBeforeLogout(cleanup: () => Promise<void>): () => void {
  this.beforeLogout.add(cleanup);
  return () => {
    this.beforeLogout.delete(cleanup);
  };
}
```

Before waiting, logout records the session generation plus the user and session
IDs from the active or parent-approval identity. This lets it recognize whether
the same login still owns the session after an asynchronous cleanup:

```ts
const epoch = this.generation;
const startingIdentity = this.identity ?? this.waitingIdentity;
const userId = startingIdentity?.userId;
const sessionId = startingIdentity?.sessionId;
const isStartingSession = () => {
  const current = this.identity ?? this.waitingIdentity;

  return (
    this.generation === epoch &&
    current?.userId === userId &&
    current?.sessionId === sessionId
  );
};
```

The logout sequence waits for every registered cleanup, then checks that the
original login still owns the session before getting a credential and again
before sending the Identity session DELETE. `Promise.allSettled` waits for all
callbacks even if one rejects, so a Location network error does not trap the
member on the sign-out screen:

```ts
try {
  await Promise.allSettled(
    [...this.beforeLogout].map(cleanup => Promise.resolve().then(cleanup)),
  );

  if (!isStartingSession()) return;

  let token: string;

  try {
    token = await this.guardianAccess();
  } catch (error) {
    if (!isStartingSession()) return;
    throw error;
  }

  if (!isStartingSession()) return;

  await this.call(
    'session',
    undefined,
    'DELETE',
    this.options.platform === 'mobile' ? token : undefined,
  );
} finally {
  if (isStartingSession()) this.dispose();
}
```

`[...this.beforeLogout]` copies the callback Set into an array. `map` makes
one promise per callback; `Promise.resolve().then(cleanup)` also turns a
synchronous exception into a rejected promise that `allSettled` can collect.
The surrounding `await` preserves the cleanup-before-revocation order.
`isStartingSession()` compares the generation, user ID and session ID, so token
rotation for the same login still passes while an OTP login that replaces it
does not. The `finally` guard prevents an old logout from clearing replacement
credentials if the session changes while the DELETE request is in flight. It
cannot cancel a server request that has already been sent.

A successfully verified replacement advances the generation and detaches the old
rotation promise before accepting its new credential:

```ts
this.generation++;
this.refreshing = undefined;
this.accept(result);
```

An older refresh can then neither overwrite the replacement nor remain cached as
its future refresh promise. If the old logout was waiting for that invalidated
refresh, its credential error is ignored only when the original login no longer
owns the session. Real credential errors for the same login still propagate.

`LiveLocation` registers its existing `stop` action with that hook. This keeps
the same controller path used by the Stop sharing button and screen cleanup:

```ts
useEffect(() => session.onBeforeLogout?.(stop), [session, stop]);
```

The method is optional on `MemberSessionAccess`, so older test doubles and
other session implementations can continue to supply only `identity` and
`access`. Disposal clears registrations as well, so a later account cannot run
cleanup callbacks from an earlier login.

```text
Before: logout -> revoke and clear session -> React unmount -> Location DELETE is unauthorized
After:  logout -> await Location stop while access works -> revoke and clear session
```

If the Location stop request itself fails, logout still succeeds. The share may
then remain on the server until its configured expiry; this hook does not claim
that a failed network request removed it. The focused regressions check that
cleanup finishes before the logout DELETE, that unregistering or disposing
removes handlers, that cleanup failure does not prevent logout, and that a
replacement login survives both a pending cleanup and an older DELETE response.
The final review checks passed 31 tests across `member-session.test.ts`
(23 cases) and `member-waiting-session.test.ts` (8 cases). They cover replacement
during cleanup, replacement during a pending refresh or logout request, a later
refresh of the replacement, and same-session rotation during cleanup. The
earlier member-session and Location client/controller run passed 27 tests and
skipped one existing opt-in PostgreSQL integration test because `GROUPS_TEST_URL`
was not supplied:

```sh
pnpm exec vitest run tests/member-session.test.ts tests/location.test.ts tests/location-client.test.ts
```

## Consent and fixed destination

The web screen selects the optional `arrivalAlert` request property only when
both a pin and the separate consent checkbox are present:

```ts
arrivalConsent && selectedPin
  ? { pinId: selectedPin.id, consent: true }
  : undefined
```

The conditional expression means “use this object only if both conditions are
true.” Without it, `undefined` is sent and the old timed-share behavior is
unchanged. The API schema allows only `pinId` and the literal `consent: true`;
strings such as `"true"` cannot accidentally become consent.

The mobile Map screen also requires an active saved pin. It loads the
authenticated Location snapshot, then keeps only pin IDs, labels and expiry
times for its radio list; raw coordinates are not copied into screen state.
The helper builds the request only for a valid selection:

```ts
arrivalAlert = arrivalAlertForSelection(arrivalAlerts, selectedPin?.id);
```

When the switch is off, the helper returns no alert request. When it is on but
there is no selected active pin, it throws instead of choosing a default. Before
the POST, the native confirmation names the destination and explains the
audience:

```ts
arrivalAlertDisclosure(name, selectedPin.label)
```

The POST includes only the selected pin ID and literal consent. The client
forwards Expo's reported accuracy only for this alert-enabled share. Location
still applies the same server-side freshness and accuracy rules for web and
mobile. A mobile owner may withdraw alert consent while leaving timed location
sharing active; the server revokes the alert row, while Stop ends both.

The server reads the current pin while the share transaction is open and stores
a fresh coordinate object. It does not keep a reference to the pin's JSON object:

```ts
await db.query(
  `INSERT INTO location_arrival_alerts(
     share_id,group_id,owner_id,pin_id,destination,destination_label
   ) VALUES($1,$2,$3,$4,$5,$6)`,
  [share.id, gid, uid, arrivalAlert.pinId,
    { latitude: position.latitude, longitude: position.longitude },
    position.label ?? 'Saved pin'],
);
```

`$1` through `$6` are database parameters, not string substitutions. The `pinId`
query already required an unexpired pin in the same group, then checked its
creator's current membership. Saving the coordinates makes later edits to that
pin irrelevant to this share. The selected destination is not returned in other
members' group snapshots. While consent remains active, the owner sees only the
pin ID and label in their Location snapshot, allowing the web screen to restore
the revoke control after a reload. Destination coordinates remain available only
to the alert evaluation and the owner's authenticated Location data export.

## Point checks and transactional idempotency

TypeScript represents GPS accuracy as an optional number because old share
clients may not send it. Alert evaluation deliberately requires it:

```ts
return (
  capturedAt <= now &&
  now - capturedAt <= 60_000 &&
  typeof accuracy === 'number' &&
  accuracy <= 50 &&
  haversineDistanceMeters(point, destination) + accuracy <= 100
);
```

`<=` includes the exact 60-second, 50m and 100m boundaries. A point with no
accuracy, a future timestamp or an old timestamp simply does not qualify for an
alert; it does not change ordinary sharing. Haversine distance estimates the
shortest distance over the Earth's surface, rather than a straight line on a
flat map.

The existing route takes a row lock before storing a newer sequence. A row lock
makes simultaneous database transactions wait for each other on that share:

```ts
const row = await db.query(
  'SELECT seq,stopped,ends FROM location_shares WHERE gid=$1 AND id=$2 AND uid=$3 FOR UPDATE',
  [gid, sid, uid],
);
```

After the point qualifies, Location changes `reached_at` only where it is still
empty and `revoked_at` is empty. The alert table has one row per share; the point
transaction then inserts the event with the same PostgreSQL transaction client.
If event insertion fails, the point update and alert claim roll back together.
Concurrent valid fixes therefore cannot create two durable events for one
share/destination.

`location.arrival` carries only group, share, alert and arriving-user IDs. Its
strict shared event schema rejects extra fields, including coordinates. Event
publishing uses the existing Location outbox; application logs do not write point
bodies or event payloads.

## Stop, revoke and handoff behavior

`DELETE /shares/{shareId}/arrival-alert` revokes consent without stopping the
timed share. Stopping a share, expiry cleanup, member revocation, and a policy
disable also revoke the alert. Before a future notification insert, Location's
`CheckArrivalEventCurrent` RPC verifies that every identifier matches the
stored outbox event and alert/share rows, consent is not revoked, the share is
not stopped or expired, and effective Location policy remains enabled.
The mandatory fanout adapter must also check the arriving member and each
recipient's current membership and account status. It checks the arriving member
before fanout and rechecks both users immediately before every inbox insert.

The Notifications `fanoutArrivalEvent` helper is intentionally not called by
the production `consumer.ts` or a runtime. If a local/test adapter invokes it,
it must provide the current-eligibility callback; the helper fails closed when
that callback rejects the arriving member or a recipient. It uses Groups
`ListEligibleGroupMembers(groupId, pageSize, pageToken)` for active, policy-
eligible group members, excludes the arriving member, and writes an inbox row
only. The recipient/event unique index makes duplicate inbox insertion harmless.
The SQL insert also checks `muted_group_ids` at insertion time and returns whether
it created a row; the fanout count includes only newly inserted inbox rows.

Production delivery is not enabled. The Groups eligible-member RPC and
method-specific authorization exist, but production mutual-TLS certificates
and allowlists must be provisioned before Notifications can call them. The
Location current-event RPC is implemented locally; the Notifications consumer
adapter that calls it and fans out the outbox event is not implemented here.
Identity has no current account-status RPC for an arbitrary inbox recipient,
so account-suspension checks cannot be replaced with client claims or a
permissive callback.

The approved contract and remaining integration gates are recorded in the
[Location next-phase proposals](../../../docs%20v2/team-tasks/location-next-phase-proposals.md).
Niviya approved the private RPC structure. `arriving_user_id` maps to the
existing `location.arrival` v1 field `data.arrivedUserId`; the shared event
schema was not duplicated or changed. The Notifications stream still does not
subscribe to `location.events`. Nandha owns the separate trusted account-status
contract and Identity implementation.

The RPC boundary is defined in `internal.proto` and implemented in
[`arrival-rpc.ts`](../../../services/location/src/arrival-rpc.ts):

```ts
const reference = {
  id: call.request.eventId,
  data: {
    groupId: call.request.groupId,
    shareId: call.request.shareId,
    alertId: call.request.alertId,
    arrivedUserId: call.request.arrivingUserId,
  },
};

done(null, { current: await isCurrent(reference) });
```

The TypeScript property is `arrivedUserId`, matching the shared JSON event
field. The RPC request uses the approved protobuf name `arriving_user_id`; this
mapping keeps the private request aligned with the existing event without
changing that event's version-1 payload. All five identifiers must be valid
UUIDs; malformed input returns `INVALID_ARGUMENT`. A valid but stale or
mismatched event returns `current: false`; database failures return
`UNAVAILABLE` so the Notifications worker can retry.

`arrivalEventIsCurrent` joins the durable outbox entry to its alert and share.
It compares the request IDs to the event envelope and event data, checks that
consent was recorded and the alert was reached but not revoked, checks that the
share belongs to the same group/user and remains active, then applies the
effective Location policy. It returns no coordinates, destination label or
recipient data. The RPC requires a client certificate and an explicit
method-specific fingerprint allowlist. An empty list denies all callers;
malformed fingerprint configuration prevents startup.

Groups uses a different fingerprint allowlist for each private method:
`CheckMembership` and `ListEligibleGroupMembers` do not inherit each other's
permissions. Local TLS tests use separate disposable service certificates,
test a same-CA unauthorized caller, and verify certificate rotation by
restarting with the replacement fingerprint.

The approved team tasks assign Location work to Pavi and put DevOps work on
hold. Nandha owns the trusted Identity account-status contract and
implementation. Niviya owns the production Notifications consumer. The
production certificate approver still needs to be assigned; this branch does
not provision certificates or add the production adapter.
Mobile consent UI is implemented, but Android compilation, permission/device
acceptance and real-location testing remain pending.

## Migrations and verification

Location migration `005_arrival_alerts.sql` stores the fixed destination and
consent/revocation state. Notifications migration `005_arrival_event_id.sql`
adds the event/recipient deduplication key. Readiness checks require their new
columns/tables; apply migrations before starting the services. Migrations never
run automatically during API startup.

Focused checks:

```powershell
pnpm exec vitest run tests/location-arrival.test.ts tests/location-client.test.ts tests/notifications-arrival.test.ts
pnpm exec vitest run tests/location-arrival.test.ts tests/location-client.test.ts tests/notifications-arrival.test.ts tests/location-arrival-rpc.test.ts tests/groups-membership-mtls.test.ts tests/a06-tls.test.ts
pnpm exec vitest run tests/location.test.ts
pnpm exec vitest run tests/mobile-location.test.ts tests/mobile-location-background.test.ts tests/mobile-location-native.test.mjs
```

The Location PostgreSQL test requires a disposable `GROUPS_TEST_URL`; without
it, Vitest skips that database case. The first command uses synthetic event and
coordinate values only. Run repository type and contract checks after focused
tests; do not enable the Notifications event consumer as part of this feature.
The mobile tests use synthetic positions and mocked Expo adapters; they do not
replace a native build or physical-device acceptance.

Current verification: the focused arrival/TLS suite passed 27 tests across six
files. The Groups and Location PostgreSQL integration files passed 2 tests
against an isolated disposable database; its container, network and volume
were removed afterward. `pnpm contracts`, `pnpm typecheck`, and targeted
ESLint passed. These results do not establish production certificate
provisioning, a running Notifications consumer, Identity account-status
integration or phone acceptance.

### Cross-service readiness test boundary

The new [arrival integration readiness test](../../../tests/arrival-integration-readiness.test.ts)
starts the actual Groups membership handler and Location arrival RPC on ephemeral
ports with disposable mTLS certificates. Notifications' existing
`listEligibleGroupMembers` client calls the real Groups handler. The Groups
handler's database query is mocked to return a controlled member list, and the
inbox adapter uses an in-memory event/recipient set. This verifies RPC wiring,
workload authorization and fanout ordering; it does not validate production
Groups SQL or the production inbox insert.

The test's current-user adapter makes the Location RPC call, then combines that
answer with explicit fixture membership and account flags:

```ts
const result = await rpc(notificationsClient, locationMethod, {
  eventId: value.id,
  groupId: value.data.groupId,
  shareId: value.data.shareId,
  alertId: value.data.alertId,
  arrivingUserId: value.data.arrivedUserId,
});
return result.current && membership.get(userId) === true && accountActive.get(userId) === true;
```

`rpc(...)` is the actual private mTLS call. The two `Map` lookups are synthetic
fixtures: `true` means the test treats that user as currently eligible, while
`false` models a stale membership or inactive account. They are not responses
from Identity or a production account-status RPC. The suite also flips a
fixture after Groups returns candidates to check that fanout skips a member who
loses membership before insertion. Consent withdrawal and Location share-session
expiry are represented by synthetic Location validity responses; the separately tested
Location SQL boundary checks persisted consent, stopped shares and share expiry.

The direct cross-service test command is:

```powershell
pnpm exec vitest run tests/arrival-integration-readiness.test.ts
```

It passed 2 tests: successful fixture fanout and denied workloads at both RPC
boundaries. The [Location validity readiness test](../../../tests/location-arrival-validity-readiness.test.ts)
passed 6 tests with actual Location migrations and PostgreSQL queries through
the real mTLS RPC. That evidence covers Location event/share validity and query
failure mapping. The [inbox readiness test](../../../tests/arrival-inbox-readiness.test.ts)
passed 3 tests with actual Notifications migrations and PostgreSQL inserts: a
concurrent duplicate creates one event/recipient row, redelivery after a
partial fanout does not duplicate an earlier row, and the insert-time mute
check suppresses a recipient even when its earlier preference check was stale.
These SQL tests exercise their adapter functions directly; they do not add the
missing Notifications production consumer or Identity account-status RPC.

The concurrency assertion in the [inbox readiness test](../../../tests/arrival-inbox-readiness.test.ts)
collects eight simultaneous insert results:

```ts
const outcomes = await Promise.all(
  Array.from({ length: 8 }, () => insertArrivalInboxNotification(recipient, event)),
);
expect(outcomes.filter(Boolean)).toHaveLength(1);
```

`Promise.all` waits for all eight database calls. `filter(Boolean)` keeps only
the calls that actually inserted a row; the other calls return `false` when
PostgreSQL's event/recipient unique key rejects their duplicate. This test runs
the real `insertArrivalInboxNotification` SQL against migrated disposable
PostgreSQL, while the preceding cross-service test's in-memory key set remains
only a fixture.

The production insert in
[`arrival.ts`](../../../services/notifications/src/arrival.ts) also checks
muted groups inside the SQL statement, so a preference change after a caller's
precheck still blocks the row:

```sql
WHERE NOT EXISTS (
  SELECT 1 FROM notification_preferences
  WHERE user_id=$2 AND $3=ANY(muted_group_ids)
)
ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING
```

`$2` is the recipient and `$3` is the group. `ON CONFLICT ... DO NOTHING`
makes the same event/recipient insertion safe on redelivery. The new SQL tests
verify this adapter behavior only; production event consumption remains a
separate unfinished flow.

## Extend safely

If a production consumer is approved later, add a dedicated adapter that performs
all of these checks immediately before insertion: current Location alert state,
current Groups eligibility, current recipient account status, and muted-group
preference. Provision the mutual-TLS certificate and allowlist out of band.
Keep the event payload metadata-only and keep notification copy free of
coordinates or destination labels.
