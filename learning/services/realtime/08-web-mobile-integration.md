# 08 · A05 web/mobile integration and verification boundaries

[Previous: Shared client](07-reconnect-client-code-and-logic.md) · [Index](README.md) · [Next: actual producers](09-producers-and-member-access.md)

**Study goal:** Wire platform adapters to verified login and snapshot providers without confusing fixture acceptance with finished application screens.

## Current integration status

The browser/native factories and shared React hook are implemented. The earlier helper acceptance retains labeled synthetic JWT/membership/snapshot fixtures. Actual application integration is now implemented separately: owner transactions publish real invalidations, the group-feed worker consumes them, and member-mode screens use actual Identity login and authorized snapshots. Read [09: producers and member verification](09-producers-and-member-access.md), then [10: screen code and logic](10-member-screens-and-verification.md). The old demo remains explicitly separate; physical-device and deployed-provider checks still require their environments.

## packages/realtime-client/transport.ts

PlatformOptions reuses the shared core options but makes token/fetch/socket integration explicit.

[Open source](../../../packages/realtime-client/transport.ts).

### Shapes before operations

```ts
export interface PlatformOptions extends Omit<ClientOptions, 'ticket' | 'socket'> {
  apiOrigin: string;
  token(signal: AbortSignal): Promise<string>;
  fetch?: typeof globalThis.fetch;
  socket?: (url: string) => SocketTransport;
}
```

Interfaces and unions describe shapes for TypeScript. They disappear at runtime; frame validators and storage checks still inspect actual values. Optional ? means absent is allowed; it does not mean a caller may bypass authorization.

### constructor

```ts
/** Carry status for retry/denial decisions while excluding sensitive HTTP response bodies. */
  constructor(readonly status: number) { super('Realtime request failed'); }
```

TransportError carries a public numeric status for retry versus denial decisions; response bodies/credentials are excluded. It is not a replacement authentication error contract.

### platformClient

```ts
/** Keep token refresh outside this helper; platform differences are explicit in request context. */
export function platformClient(options: PlatformOptions, context: 'web' | 'mobile'): RealtimeClient {
  const origin = new URL(options.apiOrigin);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') {
    throw new Error('API origin must contain only scheme and host');
  }
  if (origin.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) {
    throw new Error('Plaintext ticket requests are restricted to loopback development');
  }
  return new RealtimeClient({
    ...options,
    socket: options.socket ?? (url => new globalThis.WebSocket(url) as unknown as SocketTransport),
    ticket: async signal => {
      const token = await options.token(signal);
      const response = await (options.fetch ?? globalThis.fetch)(origin.origin + '/v1/realtime/tickets', {
        method: 'POST', signal, credentials: 'omit',
        headers: { Authorization: `Bearer ${token}`, 'X-CircleUp-Client': context },
      });
      if (!response.ok) throw new TransportError(response.status);
      const body = await response.json();
      if (typeof body.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.ticket)) throw new Error('Invalid ticket response');
      return body.ticket;
    },
  });
}
```

Validate a clean API origin and require HTTPS outside loopback. Build the shared client with either the supplied transport or global WebSocket (available in browsers and React Native). For each attempt ask the host for an access token, POST /v1/realtime/tickets with web/mobile context and credentials omitted, propagate safe HTTP failure status and validate the returned ticket. Native does not invent an Origin; the actual browser supplies its own Origin. The host owns refresh/login and must serialize refresh calls. The structural transport assertion describes matching callback/send/close APIs, not a runtime authorization check.

## packages/realtime-client/web.ts

Browser-specific entry point; the rest of recovery logic is shared.

[Open source](../../../packages/realtime-client/web.ts).

### createWebClient

```ts
/** Browser supplies Origin itself; fetch omits cookies and uses the application's in-memory token. */
export function createWebClient(options: PlatformOptions) {
  return platformClient(options, 'web');
}
```

Select web context while retaining injected fetch/WebSocket hooks for tests. Use a trusted HTTPS page origin that matches the Realtime configuration. A Node test that supplies an Origin header is not physical browser/CORS evidence.

## packages/realtime-client/native.ts

React Native-specific entry point; it does not enable background GPS or bypass membership.

[Open source](../../../packages/realtime-client/native.ts).

### createNativeClient

```ts
/** React Native uses mobile bearer context; physical-device URLs/lifecycle come from its host app. */
export function createNativeClient(options: PlatformOptions) {
  return platformClient(options, 'mobile');
}
```

Select mobile context and the native WebSocket/fetch runtime. Host lifecycle should dispose the client on logout/account switch and decide foreground/background behavior. For direct loopback development use adb reverse or trusted HTTPS; remote plaintext URLs are rejected.

## packages/realtime-client/use-realtime.ts

This small hook is reusable by React web and React Native hosts once their real identity/snapshot dependencies are wired.

[Open source](../../../packages/realtime-client/use-realtime.ts).

### useRealtime

```ts
/** A memoized actor-specific client is shared by both React web and React Native hosts. */
export function useRealtime(client: RealtimeClient, groupIds: readonly string[]): void {
  const groups = [...new Set(groupIds)].sort().join(',');
  useEffect(() => {
    client.connect();
    return () => client.close();
  }, [client]);
  useEffect(() => {
    const ids = groups ? groups.split(',') : [];
    for (const groupId of ids) client.subscribe(groupId);
    return () => { for (const groupId of ids) client.unsubscribe(groupId); };
  }, [client, groups]);
}
```

Deduplicate/sort group IDs into a stable dependency string. The first effect connects a memoized actor-specific client and closes it on cleanup. The second effect subscribes the current IDs and unsubscribes them when the list/client changes. Effects are React lifecycle hooks, not server authorization. A host should useMemo to construct a new client when verified user/session changes and pass snapshot/apply/clear callbacks that own its UI state. No component should create a new client on every render.

## What a host must supply

Provide actorKey from the verified user/session, a token callback using in-memory auth, an authorized snapshot loader accepting AbortSignal, a synchronous apply callback and a clear callback. Return data from snapshot; do not set state inside it. The current Groups screen constructs an actor/group-specific client inside an effect and closes it on cleanup; useRealtime remains available for hosts that memoize the client separately. The implemented MemberSignIn/MemberSession flow is explained in lesson 10. Demo credentials cannot replace a real Identity token.

## Verify and extend

See [operational commands](../../../services/realtime/README.md) and [package usage](../../../packages/realtime-client/README.md). Helper tests cover TTL reset, dedup, paging/trimming, cancellation and two instances. New complete-provider tests additionally prove automatic dispatch, rendered browser login-to-map updates, actual snapshot reload after expired history, native adapter recovery and removal denial. Physical Android, hosted CI and deployed gateway/private TLS checks remain unverified. Final evidence is in [the verification report](../../verification/2026-12-21-a05-completion.md).

Exercise: identify the owner of each callback in your intended screen. Explain why embedding local-1 or reading another service’s database in the client would invalidate the integration. Interview question: what does an AbortSignal guarantee, and why is an epoch check still needed?
## Android socket Origin handling

The installed React Native Android WebSocket module inserts an Origin derived
from the socket URL when no Origin header is supplied. The native adapter
passes an explicit empty Origin to suppress that default. Browser sockets
retain their normal Origin handling. The mobile ticket request still uses
the authenticated bearer session, and the socket still requires the ticket.
The server's browser Origin check remains in place.

```ts
return new NativeSocket(url, undefined, { headers: { origin: '' } });
```

`undefined` leaves the optional subprotocol argument unset. The third argument
is React Native's connection-options object; it is not a browser WebSocket
argument. The constructor type assertion describes that native overload to
TypeScript without changing the runtime object. `options.socket ?? ...` keeps
an explicitly supplied socket adapter, which is useful in tests. Only the
default native constructor receives this header; the web client is unchanged.

On 26 December, two physical Android phones showed live updates connected and
received incoming calls without a Home/foreground refresh in both directions.
The observations completed within 8.8 and 7.3 seconds, including UI automation;
these are not isolated delivery-latency measurements. Both calls were declined
and ended afterward. The constructor regression and existing client tests
passed 14/14; the complete check passed 740 tests with 289 fixture-dependent
skips. See the [device record](../../mobile/08-android-device-build.md) for scope.
This establishes in-app foreground delivery, not a ringtone, Android system
notification, lock-screen ringing or background push acceptance.
