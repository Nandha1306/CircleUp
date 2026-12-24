# 10 · Signed-in screens, code flow and verification

[Previous: producers and member access](09-producers-and-member-access.md) · [Index](README.md) · [Next: live revocation and TLS](11-live-revocation-and-tls.md)

**Study goal:** Follow actual Identity login into Groups and Location, explain recovery and modify the integration without leaking state between users.

## 1. Read in this order

Read Identity registration/session lessons first, then Realtime 05 → 06 → 07 → 08 → 09 → this lesson. Keep [MemberSession](../../../packages/member-ui/session.ts), [MemberSignIn](../../../packages/member-ui/SignIn.tsx), [Groups](../../../packages/groups-ui/Groups.tsx) and [Location](../../../packages/location-ui/Location.tsx) open beside the guide. Do not start by memorizing every line: trace the concrete input, async operation, result, state update and cleanup for each meaningful block.

## 2. Language and React concepts first

`platform: 'web' | 'mobile'` is a union of two allowed labels. `field?: Type` means optional. `private` keeps a class member inside its implementation. A callback is a function another part of the program calls later, for example `changed()` asks React to render again. A Promise represents an unfinished operation; storing the same Promise lets concurrent callers wait for one shared refresh.

`useState` stores screen data between renders. `useMemo` retains one session object while origin/platform stay the same. `useEffect` starts work after render and returns cleanup for dependency changes/unmount. The `key` tells React when a subtree belongs to a different user or group and must be replaced. These framework tools manage lifecycle; API verification and membership checks still decide permissions.

## 3. Request and verify through actual Identity endpoints

[Actual source](../../../packages/member-ui/session.ts)

```ts
async request(email: string): Promise<void> {
    await this.call('otp/request', { email });
  }
```

[Actual source](../../../packages/member-ui/session.ts)

```ts
async verify(email: string, code: string, profile?: { displayName: string; dateOfBirth: string; region: string; consentVersion: string }): Promise<void> {
    const epoch = this.generation;
    const result = await this.call('otp/verify', { email, code, ...(profile ? { profile } : {}) });
    if (epoch !== this.generation) return;
    this.accept(result);
  }
```

Input example: member@example.test and delivered code 123456, with a new-account profile. request POSTs to /v1/auth/otp/request. verify POSTs to /v1/auth/otp/verify and receives the existing session contract. Identity owns email normalization, OTP state and age validation. Existing users can leave profile fields blank. The generation value is a lifecycle counter: if logout/unmount changed it while HTTP was in flight, ignore the stale result.

[Actual source](../../../packages/member-ui/session.ts)

```ts
private async call(path: string, body?: object, method = 'POST', token?: string, signal?: AbortSignal) {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    const timer = setTimeout(cancel, 8000);
    try {
      const response = await fetch(this.options.origin + '/v1/auth/' + path, {
        method,
        signal: controller.signal,
        credentials: this.options.platform === 'web' ? 'include' : 'omit',
        headers: {
          'X-CircleUp-Client': this.options.platform,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!response.ok) {
        const error = Object.assign(new Error(response.status === 429 ? 'Wait before requesting another code.' : 'Identity request denied or unavailable.'), { status: response.status });
        throw error;
      }
      return response.status === 204 ? undefined : await response.json();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
```

Web calls include cookies because Identity refresh/logout uses its existing Secure HttpOnly cookie. Mobile calls omit cookies and carry the refresh token in the explicit body. X-CircleUp-Client identifies the transport policy. AbortController cancels a hung request after eight seconds, and finally clears the timer/listener on success or failure. The UI reports safe failure text and status rather than exposing provider messages. Exact HTTPS Origin must match Identity configuration.

[Actual source](../../../packages/member-ui/session.ts)

```ts
function labels(token: string): MemberIdentity {
  const value = JSON.parse(decodeURIComponent(Array.from(atob(token.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')))
    .map(char => '%' + char.charCodeAt(0).toString(16).padStart(2, '0')).join('')));
  if (typeof value.sub !== 'string' || typeof value.sid !== 'string' || typeof value.email !== 'string' || typeof value.exp !== 'number') {
    throw new Error('Invalid login response');
  }
  return { userId: value.sub, sessionId: value.sid, email: value.email, expiresAt: value.exp * 1000 };
}
```

[Actual source](../../../packages/member-ui/session.ts)

```ts
this.accept
```

labels decodes the returned payload to display user/email/session/expiry. replaceAll converts base64url characters, atob decodes bytes and percent decoding reconstructs UTF-8 text. This is presentation parsing, never signature verification. APIs use the shared jose verifier. accept keeps access and mobile refresh credentials in memory, then triggers a render. No token is written to localStorage or a URL. Full page reload currently requires signing in again; persistence/secure native storage is a future owning-auth decision, not silently implemented here.

## 4. Serialize refresh and dispose correctly

[Actual source](../../../packages/member-ui/session.ts)

```ts
async access(signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) throw new Error('Request cancelled');
    if (!this.identity || !this.token) throw Object.assign(new Error('Sign in first'), { status: 401 });
    if (this.identity.expiresAt > Date.now() + 30_000) return this.token;
    if (!this.refreshing) {
      const epoch = this.generation;
      this.refreshing = this.call('session/refresh', this.options.platform === 'mobile' ? { refreshToken: this.refreshToken } : undefined)
        .then(result => {
          if (epoch !== this.generation) throw new Error('Session changed');
          return this.accept(result);
        })
        .catch(error => {
          if (epoch === this.generation) this.dispose();
          throw error;
        })
        .finally(() => {
          if (epoch === this.generation) this.refreshing = undefined;
        });
    }
    return this.refreshing;
  }
```

If the access token has more than 30 seconds left, return it. Otherwise start exactly one refresh and store its Promise. Three simultaneous snapshot/ticket requests await that one rotation, so they cannot reuse a one-time refresh credential independently. A caller’s AbortSignal prevents an already-cancelled request; it does not cancel a refresh needed by other callers. Each caller passes its own signal to its eventual HTTP fetch. The refresh has its own eight-second timeout.

then accepts the rotated credential only for the same generation; catch clears a denied/unavailable login; finally clears only that generation’s refresh reference. Without this guard, a late old refresh could overwrite a newer login or erase the newer refresh Promise.

[Actual source](../../../packages/member-ui/session.ts)

```ts
async logout(): Promise<void> {
    try {
      const token = await this.access();
      await this.call('session', undefined, 'DELETE', this.options.platform === 'mobile' ? token : undefined);
    } finally {
      this.dispose();
    }
  }
```

[Actual source](../../../packages/member-ui/session.ts)

```ts
this.dispose
```

Logout attempts server revocation and always clears local memory in finally. If the network fails, local disposal is guaranteed but server revocation is not confirmed. Disposal increments generation, removes credentials and identity, and prompts React to unmount the signed-in group subtree. The group effect closes its actor-specific socket. Realtime’s existing revocation feed remains a separate dependency.

## 5. Shared sign-in form

[Actual source](../../../packages/member-ui/SignIn.tsx)

```ts
export function MemberSignIn({ origin, platform, Line, Field, Button, children }: SignInControls & {
  origin: string; platform: 'web' | 'mobile'; children(session: MemberSession): ReactNode;
}) {
  const [, render] = useState(0);
  const session = useMemo(() => new MemberSession({ origin, platform, changed: () => render(value => value + 1) }), [origin, platform]);
  useEffect(() => () => session.dispose(false), [session]);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [dob, setDob] = useState('');
  const [region, setRegion] = useState('IN');
  const [message, say] = useState('');
  const [busy, working] = useState(false);
  const run = async (action: () => Promise<void>) => {
    working(true); say('');
    try { await action(); }
    catch (error) { say(error instanceof Error ? error.message : 'Request failed'); }
    finally { working(false); }
  };
  if (session.identity) return <>
    <Line text={'Signed in · ' + session.identity.email} />
    <Button label="Sign out" disabled={busy} press={() => void run(() => session.logout())} />
    {children(session)}
  </>;
  return <>
    <Line text="Member sign-in · use your delivered email code" />
    <Field label="Email" value={email} change={setEmail} />
    <Button label="Request code" disabled={busy} press={() => void run(async () => { await session.request(email); say('Code requested. Check your configured mailbox.'); })} />
    <Field label="Verification code" value={code} change={setCode} />
    <Line text="New account only: complete the following profile fields." />
    <Field label="Display name" value={name} change={setName} />
    <Field label="Date of birth (YYYY-MM-DD)" value={dob} change={setDob} />
    <Field label="Country code" value={region} change={setRegion} />
    <Button label="Verify and sign in" disabled={busy} press={() => void run(async () => {
      await session.verify(email, code,
        name || dob ? { displayName: name, dateOfBirth: dob, region, consentVersion: 'v1' } : undefined);
      // Do not leave the previous member's code or profile in the form after logout.
      setCode('');
      setName('');
      setDob('');
      setEmail('');
    })} />
    {message && <Line text={message} />}
  </>;
}
```

The form accepts existing web/native controls, so it does not add a second UI framework. Its run callback sets busy state, awaits the operation and presents a safe message. On success children(session) renders Groups with the actual identity. The same session object survives ordinary renders. Cleanup calls dispose(false), invalidating late callbacks without requesting another render during unmount. The UI never reads the internal fake OTP mailbox. Email delivery remains configured by Identity; tests inspect a guarded in-memory mailbox only from the trusted test process.

## 6. One feed owns one group snapshot

```tsx
// One group feed refreshes membership and Location together using the same verified actor.
  useEffect(() => {
    if (!session?.identity || !feed || active?.status !== 'active') return;
    let alive = true;
    const make = feed.platform === 'web' ? createWebClient : createNativeClient;
    const client = make({
      actorKey: session.identity.userId + '/' + session.identity.sessionId,
      apiOrigin: feed.origin, socketUrl: feed.socketUrl, token: signal => session.access(signal),
      snapshot: async (groupId, signal) => {
        const [current, members, locations] = await Promise.all([
          api('/' + groupId, 'GET', undefined, undefined, signal),
          api('/' + groupId + '/members', 'GET', undefined, undefined, signal),
          fetch((locationOrigin ?? 'http://127.0.0.1:8105') + '/v1/groups/' + groupId + '/location', {
            signal, credentials: 'omit', headers: { Authorization: 'Bearer ' + await session.access(signal) },
          }).then(async response => {
            if (!response.ok) throw Object.assign(new Error('Snapshot unavailable'), { status: response.status });
            return response.json();
          }),
        ]);
        return { current, members, locations };
      },
      apply: (_groupId, value) => {
        if (!alive) return;
        const data = value as { current: Group; members: { items: Member[] }; locations: Snapshot };
        setGroups(previous => previous.map(group => group.id === data.current.id ? data.current : group));
        setMembers(data.members.items); setLiveSnapshot(data.locations);
      },
      clear: () => {
        if (!alive) return;
        setMembers([]); setLiveSnapshot(undefined); select('');
        setGroups(previous => previous.filter(group => group.id !== id));
      },
      state: state => {
        if (alive) setConnection(state === 'live' ? 'Live updates connected' : state === 'denied' ? 'Group access changed' : 'Refreshing live updates…');
      },
    });
    client.subscribe(id); client.connect();
    return () => { alive = false; client.close(); };
  }, [session, feed?.origin, feed?.socketUrl, feed?.platform, locationOrigin, id, active?.status]);
```

The client is created when a real actor has selected an active group. actorKey combines user UUID and session UUID. Each reconnect asks session.access for a current bearer token and obtains a new single-use ticket. The snapshot callback uses Promise.all to load the current group, members and Location over their actual authorized HTTP APIs. It returns data; it does not mutate React state itself.

Only apply updates React after the shared client checks epoch/subscription validity. clear removes protected group/member/location data after denial. The effect cleanup sets alive=false before close, preventing old close callbacks from removing a new screen. Dependency changes (group/session/config/status) replace the old feed. Group action errors preserve numeric status so snapshot 401/403 stops retries and clears state.

Forming groups cannot subscribe until minimum membership is reached. A three-second status-discovery poll runs only while forming; after activation the actual feed supplies snapshot invalidations. Existing local demo mode retains its original polling/account switcher. Member mode never turns a UUID into local-1 and never supplies a fake snapshot.

## 7. Location freshness, actions and limits

[Actual source](../../../packages/location-ui/model.ts)

```ts
export function markersFor(data: Snapshot, now: number, nameFor?: (userId: string) => string) {
  const markers: Marker[] = [];
  function add(p: Position, key: string, label: string, pin: boolean) {
    const x = p.longitude * 10000,
      y = 100 - (p.latitude * 100) / 0.006;
    markers.push({ key, label, pin, x, y });
  }
  for (const s of data.shares)
    if (Date.parse(s.endsAt) > now && s.latestPoint &&
        (!s.latestPointExpiresAt || Date.parse(s.latestPointExpiresAt) > now))
      add(s.latestPoint, s.id, nameFor ? nameFor(s.userId) : 'User ' + s.userId[0], false);
  for (const p of data.pins)
    if (Date.parse(p.expiresAt) > now)
      add(p.position, p.id, p.position.label || 'Pin', true);
  return markers;
}
```

`nameFor` is an optional function (the `?` means it may be missing). With it, a marker shows the member's name; without it, the demo label stays. See [real member names](../../groups/06-real-member-names.md).

Location applies the shared liveSnapshot instead of continuously polling in member mode. A local successful action reads one immediate authorized snapshot for feedback while the automatic owner event also informs other clients. A one-second clock redraw hides expired shares/pins and the separately returned latestPointExpiresAt, even while offline. Point TTL can expire before consent ends, so checking only endsAt would show stale coordinates.

The map deliberately remains a fixed illustrated park with explicitly selected simulated positions. No GPS/background tracking or map-provider migration was added. Do not mistake real member authentication and live delivery for implemented device location collection. A06 proactive policy/session invalidation and deployed private TLS authorization remain separate.

## 8. Local member setup

Keep existing ignored env files private. Copy [Groups](../../../services/groups/config.example.env) and [Location](../../../services/location/config.example.env) templates only if their local files do not exist, then replace database placeholders. Run owner migrations from lesson 09. Set MEMBER_JWT_PUBLIC_KEY_FILE/ISSUER/AUDIENCE/KEY_ID to Identity’s public configuration. Groups joins need GROUPS_IDENTITY_TARGET, the Groups client certificate directory and an explicit policy time zone (currently UTC).

For direct web development set IDENTITY_WEB_ORIGIN, REALTIME_WEB_ORIGIN and MEMBER_WEB_ORIGIN to the exact `https://localhost:5173`. Set CIRCLEUP_LOCAL_TLS_DIR for Identity, Groups, Location and Realtime to the generated local edge key/cert directory, and trust the development CA on your machine. CIRCLEUP_LOCAL remains non-production only. This preserves Identity’s Secure cookie; do not weaken it for HTTP. Gateway setup can generate the development certificates, without introducing a Docker database stack.

```powershell
# Separate terminals; complete each service’s existing provider setup first.
pnpm identity:demo
pnpm groups:serve
pnpm location:serve
pnpm groups:publish
pnpm location:publish
pnpm realtime:consume
pnpm realtime:serve
pnpm realtime:groups
pnpm web:member
```

The existing identity:publish process is also required to deliver Identity revocations. The existing realtime:events:migrate initializes Realtime’s own projection database before its workers start. web:member selects actual login instead of the default development demo. VITE_IDENTITY_ORIGIN/GROUPS_ORIGIN/LOCATION_ORIGIN/REALTIME_ORIGIN/REALTIME_SOCKET override direct defaults via Vite’s build/development environment. On deployment the configured origins can point through the gateway.

Mobile uses EXPO_PUBLIC_IDENTITY_ORIGIN/GROUPS_ORIGIN/LOCATION_ORIGIN/REALTIME_ORIGIN/REALTIME_SOCKET. Default loopback development needs adb reverse for 8101/8102/8104/8105; these values must match the running services’ HTTP versus HTTPS settings. For remote devices use trusted HTTPS/WSS. EXPO_PUBLIC_MEMBER_DEMO=1 restores the old demo only in a development build. A physical phone and certificate trust still require device verification.

## 9. Actual automated evidence and troubleshooting

[a05-complete.test.ts](../../../tests/a05-complete.test.ts) uses disposable PostgreSQL/Valkey, actual registration/session/eligibility providers, actual Groups membership RPC, real owner publishers, real Location snapshots and actual replay sockets. Its browser test renders the real member screen in Chrome locally/Chromium in Linux CI. It signs in, creates/join-activates a group, receives a pin without manual refresh, closes only the feature socket, expires replay history, receives resync_required, fetches a new snapshot and signs out. The native adapter also reconnects after real history expiry and loses access after removal.

The harness deliberately keeps only email delivery and temporary keys/certificates as fixtures. [member-session.test.ts](../../../tests/member-session.test.ts) uses synthetic display labels solely for lifecycle tests, never as a server credential. The HTTPS fixture disables keep-alive pooling, so its Node requests do not leave idle sockets holding provider shutdown open. Cleanup starts Chrome, Vite and provider shutdown independently with a separate 30-second shutdown budget. A slow Chrome exit therefore cannot prevent provider cleanup; rejected cleanup promises still fail the suite. This does not change product request deadlines. The broker recovery test allows multiple bounded publisher passes because other suites can have events ahead of its own; one tick never promises to drain an entire backlog. The restart assertion counts only its own event ID and skips malformed retained poison fixtures from previous runs. Failure tests cover rollback, stable-ID retry, pending cache-outage work, five-attempt poison quarantine, denied fixture/admin access, serialized rotation and stale login disposal. All flags must be enabled explicitly against disposable providers; skipped suites are not verification.

Required flags: A05_FULL_TEST=1, A05_BROWSER_TEST=1, EVENTS_LOCAL_FIXTURE=1 and REALTIME_LOCAL_FIXTURE=1. Configure isolated IDENTITY_DATABASE_URL/GROUPS_TEST_URL/LOCATION_TEST_URL/REALTIME_DATABASE_URL plus EVENTS_VALKEY_URL/REALTIME_TICKETS_URL/REALTIME_REPLAY_URL. Expected owner databases are circleup_identity/groups/location/realtime. Run `pnpm exec vitest run tests/a05-complete.test.ts tests/member-session.test.ts`. Linux CI installs Chromium through playwright-core; local Windows acceptance uses installed Chrome. Test certificate trust bypass is confined to the disposable browser context; native HTTPS trusts the fixture CA explicitly.

The generic service-probe test allows 15 seconds because its callback includes cold TypeScript/schema module loading on Windows. This is a test startup allowance, not a changed API/RPC/socket response deadline.

Disposable Docker fixtures use random host ports. Docker can reassign them after an engine/container restart: read the current mapping with `docker port circleup-a05-complete-postgres 5432/tcp` and `docker port circleup-a05-complete-valkey 6379/tcp`, then configure only the test process URLs. A healthy container plus ECONNREFUSED at an old port means the mapping must be checked before changing application code.

If login fails: verify Identity readiness and matching HTTPS Origin before retrying. If join fails: verify delivered invitation recipient, actual age eligibility RPC and minimum/maximum policy. If no live update: inspect the owner outbox/publisher, Realtime group-feed worker and membership/cache readiness. Shared browser screenshots mask the invitation input even when the credential belongs to a disposable fixture. Browser test disconnect instrumentation must exclude Vite’s HMR socket: closing that socket can reload the page and discard the intentionally in-memory session.

Physical Android/iOS, deployed gateway-to-provider TLS interoperability, hosted CI and production email delivery are not certified by local browser/native-adapter tests. See the [verification record](../../verification/2026-12-21-a05-completion.md) for exact commands, counts and limitations.

### Cleanup and retained test history

Before: shutdown awaited Chrome before starting provider cleanup. After: each cleanup starts independently:

```ts
const results = await Promise.allSettled([
  close('browser', async () => browser?.close()),
  close('vite', async () => vite?.close()),
  close('providers', async () => env?.close()),
]);
const failures = results.filter(result => result.status === 'rejected');
```

An `async` function returns a promise: a value representing work that can finish later. `Promise.allSettled` waits for every promise and records success or failure, so one rejected cleanup does not skip another. `?.` calls a method only when its object exists; setup may have failed before creating it. `filter` keeps rejected results. The following source block throws `AggregateError` with those errors, preserving failure visibility. A hook timeout still fails the suite; this change does not increase product deadlines or guarantee Chrome exits on every machine.

The publisher restart assertion also scans retained stream entries. A previous run can leave deliberately malformed JSON. Its small `try`/`catch` now skips only entries that cannot be parsed while counting this test's stable event ID; exactly two valid copies are still required. No stream history is deleted to make the assertion pass.

## 10. Learn by changing one thing

Exercise: explain why a pin reaches a second client without polling, then disconnect the feature socket and explain which bookmark is reused and why an expired generation causes a snapshot. Find the callback that applies the snapshot and the API check that still enforces membership. Extension: add a new screen field through the snapshot contract, UI model, actual loader and apply, then test stale-session cancellation. Interview questions: why are useMemo and effect cleanup both needed? What is the difference between decoding and verifying a JWT? Why is refresh serialization necessary when a snapshot loads three endpoints?

