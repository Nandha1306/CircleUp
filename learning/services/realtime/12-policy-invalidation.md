# 12 · Scoped policy invalidation and feature recovery

[Reading path](README.md) · [Previous: TLS and revocation](11-live-revocation-and-tls.md)

Read [owner storage and HTTP validators](../../shared/02-scoped-policy-and-client-flow.md)
first. Previously the group feed handled Groups/Location changes and Identity
policy events could be acknowledged without reloading a feature. It now reads
policy events from all four owner streams using its own consumer group.

## From an owner commit to an authorized snapshot

Each policy event has a stable UUID and `data.policyId`, `revision` and `scope`.
The event schema validates the domain, scope and envelope before indexing.
The [group feed](../../../services/realtime/src/group-feed.ts) calls:

```ts
await this.replay.recordPolicy(policy);
```

`await` waits for the disposable Valkey index write before acknowledging the
producer stream entry. An outage leaves work recoverable. A Lua script compares
revisions and writes atomically, so reclaiming an older event cannot replace a
newer revision. Events contain invalidation metadata, not rules or coordinates.
Legacy events without scope conservatively invalidate the global scope.

In [the socket](../../../services/realtime/src/socket.ts):

```ts
const events = await this.replay.policyEvents(decision.region, decision.organizationId);
```

`decision` comes from a fresh private Groups membership check. The socket has
no caller-selected region/organization fields. The index returns relevant
global, region and organization event IDs. A changed set appends
`snapshot.changed` into the existing authorized group's replay log. Multiple
instances append the same event UUID safely because replay deduplicates it.
The server rechecks membership before sending the resulting page.

The index stores metadata for the same bounded lifetime as replay. Cache loss
or expiry can cause a conservative reload; it does not remove an owner policy
or lose a durable producer event. There is no group enumeration or cross-owner
SQL. Global changes may cause an extra reload even where a narrower complete
override means the effective values stayed the same.

## Web and native clients

The existing reconnect client advances a cursor only after the snapshot was
successfully applied. Policy events reuse that path rather than applying rule
values directly. Groups reloads group status, members and Location together.
A disabled Location feature clears its map snapshot while keeping the group
feed available for a later enable event.

The shared [album hook](../../../packages/media-client/useAlbum.ts) uses the
same web/native realtime adapters:

```ts
const stop = client.watch(group, {
```

`watch` opens a group-bound feed with callbacks for fetching, applying and
clearing an album snapshot. Cleanup calls the returned `stop` function on
group switch, unmount or native backgrounding. An unavailable Media feature
clears photos and pending source data, while keeping an authorized group feed
connected. Enabling it again reloads the album. Membership/session denial
still closes the feed and clears protected state. Account switches invalidate
conditional caches and late snapshots cannot repopulate another account.

The callback parameter uses `Pick<PlatformOptions, 'snapshot' | 'apply' | 'clear'>`.
`Pick` selects those three existing properties; `|` means any of the listed
property names. The host supplies only the feature callbacks while the client
supplies its configured ticket/socket transport. The album result also uses
`Awaited<ReturnType<MediaClient['list']>>`: square brackets select the list
method's type, `ReturnType` obtains its promise result, and `Awaited` unwraps
the promise to the page shape. This keeps the hook synchronized with the
existing Media client instead of maintaining a second page interface.

Media image processing retains its existing submitted-photo polling fallback.
Policy updates reach snapshots through the durable owner outbox and scoped
index. The index is not a general event broadcast or a durable policy database.

## Verification and next changes

Relevant checks: `tests/conditional-snapshots.test.ts`,
`tests/browser-policy-conditional.test.ts`, `tests/a06-gateway.test.ts`,
`tests/realtime-replay-integration.test.ts` and
`tests/release-member-integration.test.ts`. The last three require their
documented opt-in flags and dedicated PostgreSQL/Valkey/APISIX fixtures.
Their snapshots are explicitly labeled where fixture data replaces owner APIs;
release-member acceptance fetches actual owner APIs.

The socket reads at most four domains times three scopes per active group.
If sustained subscription volume makes this polling cost material, batch/cache
metadata reads within each authorized polling cycle. That optimization is
planned, not a second configuration service. Keep admission and delivery
membership checks fresh when optimizing.

Exercise: disable Media for organization A while A and B have live albums.
Explain why B should not reload, and why A can recover after re-enable.

[Previous: TLS and revocation](11-live-revocation-and-tls.md) · [End of current reading path](README.md)
