# 13 · Arrival alerts: consent, proximity and inbox handoff

Previous: [12 · Location policy invalidation](../realtime/12-policy-invalidation.md)

Next: [Notifications learning path](../../notifications/README.md)

README: [Location learning index](README.md)

**APP-US-024 status: Implemented (local).** Production Notifications wiring and
device acceptance remain pending.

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
        -> (future adapter) current eligibility -> muted preference -> inbox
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
`arrivalEventIsCurrent` check verifies that consent is not revoked, the share is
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

Production delivery is not enabled. The Groups eligible-member RPC exists, but
its mutual-TLS client certificate and server allowlist must be provisioned
before the Notifications consumer can call it. The repository still has no
production Location-to-Notifications adapter to check current alert state and
fan out the outbox event. Identity has no current account-status RPC for an
arbitrary inbox recipient, so account-suspension checks cannot be safely
implemented by a permissive callback.

The proposed delivery boundary is recorded in the
[Location next-phase proposals](../../../docs%20v2/team-tasks/location-next-phase-proposals.md).
It keeps the existing `location.arrival` schema unchanged and proposes a
private Location status check plus current Groups and Identity decisions.
Niviya's approval is required before changing the Notifications consumer or a
shared interface; Nandha owns the account-status contract and certificate
review. The current Notifications stream does not subscribe to `location.events`.
The proposal document records the current local status, the approval gates and
the Teacher Tracking requirements proposal.

The approved team tasks assign Location work to Pavi and put DevOps work on
hold. They do not name an individual owner for the production Notifications
consumer or the Identity account-status capability, and they do not assign a
certificate approver. Those owners must be explicitly assigned; this branch
does not provision certificates or add another team's production adapter.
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
pnpm exec vitest run tests/location.test.ts
pnpm exec vitest run tests/mobile-location.test.ts tests/mobile-location-background.test.ts tests/mobile-location-native.test.mjs
```

The Location PostgreSQL test requires a disposable `GROUPS_TEST_URL`; without
it, Vitest skips that database case. The first command uses synthetic event and
coordinate values only. Run repository type and contract checks after focused
tests; do not enable the Notifications event consumer as part of this feature.
The mobile tests use synthetic positions and mocked Expo adapters; they do not
replace a native build or physical-device acceptance.

## Extend safely

If a production consumer is approved later, add a dedicated adapter that performs
all of these checks immediately before insertion: current Location alert state,
current Groups eligibility, current recipient account status, and muted-group
preference. Provision the mutual-TLS certificate and allowlist out of band.
Keep the event payload metadata-only and keep notification copy free of
coordinates or destination labels.
