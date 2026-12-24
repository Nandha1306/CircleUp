# Shared Realtime client

Platform-neutral reconnect/snapshot recovery with thin browser and React Native adapters. This package does not implement login, refresh storage, producer dispatch or a snapshot API.

Use createWebClient from web.ts or createNativeClient from native.ts. Supply:

| Option | Host responsibility |
| --- | --- |
| actorKey | Stable verified user/session identity; create a new instance on account switch. |
| apiOrigin / socketUrl | Configured HTTPS origin and /v1/realtime/socket WSS URL. Plaintext is limited to loopback development. |
| token(signal) | Obtain a current access token from existing auth; serialize refresh there. |
| snapshot(groupId, signal) | Fetch and return authoritative authorized snapshot data; respect cancellation. Do not mutate UI here. |
| apply(groupId, data) | Commit data synchronously; called only after epoch/group guards. |
| clear(groupId) | Clear protected state on unsubscribe/denial/logout/disposal. |
| state(value) | Show connection/recovery state; disconnected data must not be presented as live. |

Illustrative host wiring (the callbacks below must be supplied by the owning application):

```ts
const client = createWebClient({
  actorKey: `${verifiedUserId}/${verifiedSessionId}`,
  apiOrigin: 'https://api.example.test',
  socketUrl: 'wss://api.example.test/v1/realtime/socket',
  token: getCurrentAccessToken,
  snapshot: loadAuthorizedSnapshot,
  apply: renderSnapshot,
  clear: clearGroupView,
});
client.subscribe(groupId);
client.connect();
// On logout/unmount/account switch:
client.close();
```

React hosts may memoize the client by verified user/session and call useRealtime(client, groupIds) from use-realtime.ts. Both web and React Native can use that hook. The current member-mode Groups screen creates and disposes an actor/group-specific client in an effect. MemberSession supplies current Identity credentials; snapshot loads actual authorized Groups/members/Location APIs. Default local web demo mode remains separate.

Only replay-safe invalidations are supported. The helper validates incoming cursor continuity, coalesces contiguous invalidations, reloads snapshots, and advances bookmarks after successful application. It does not apply arbitrary historical deltas. Bookmarks remain in memory; tickets never appear in URLs or persistent storage. Denial clears state; ordinary network failure retries with capped jittered backoff and a fresh ticket.

Operational configuration/tests: [Realtime service](../../services/realtime/README.md). Local code/logic walkthroughs: [client recovery](../../learning/services/realtime/07-reconnect-client-code-and-logic.md), [platform integration](../../learning/services/realtime/08-web-mobile-integration.md). Learning remains under the existing ignore rule.

Subscription admission is serialized: the next group starts after the previous ready boundary, preventing a burst from overflowing the server input queue. Subscription progress is bounded at 30 seconds. Server heartbeat frames arrive every ten seconds; 25 seconds without a validated frame triggers reconnect for a silent half-open socket. Authorization denials cancel in-flight snapshot work immediately.
