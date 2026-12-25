# 8. Line by line

Previous: [Code tour](07-code-tour.md) · [Index](README.md) · Next: [Terms](09-terms.md)

This is the main code, copied here with each line explained. First: a user starts and joins a call. Then: a user logs in. Read a block, open the real file, then cover the table and explain the code yourself.

## A. Starting a call

### A1. The button

[Calls.tsx:160](../../packages/calls-ui/Calls.tsx#L158-L167)

```tsx
<button type="button" disabled={busy} onClick={() => void controller.start('audio')}>
  Start audio call
</button>
```

| Code | Meaning |
| --- | --- |
| `<button>` inside TypeScript | This is **JSX**: HTML-like code that React turns into the page |
| `disabled={busy}` | The button is off while a request runs, so a double click does nothing |
| `onClick={() => ...}` | Run this function when clicked, not now |
| `void` | We do not wait for the result here |
| `'audio'` | The call mode; the other button sends `'video'` |

### A2. The screen logic

[controller.ts:188](../../packages/calls-ui/controller.ts#L187-L216)

```ts
async start(mode: CallMode): Promise<void> {
  if (this.disposed || this.state.busy || this.joinedId) return;

  const attempt = ++this.attempt;
  this.set({ busy: true, phase: 'connecting', notice: '' });
  let call: Call | undefined;

  try {
    call = await this.api.start(mode);
  } catch (error) {
    if (!(error instanceof CallError) || error.code !== 'CALL_ALREADY_ACTIVE') {
      if (attempt === this.attempt) this.set({ busy: false, phase: 'idle', notice: noticeOf(error) });
      return;
    }

    call = await this.api.active().catch(() => undefined);
  }
```

| Code | Meaning and reason |
| --- | --- |
| `if (this.disposed \|\| ...) return;` | Stop if the screen is closed, a request is running, or we are already in a call |
| `const attempt = ++this.attempt;` | Give this try a number. If the user cancels, the number changes and this old try is ignored |
| `this.set({ ... })` | Update the state, so React shows "Connecting…" |
| `await this.api.start(mode)` | Send the request and wait for the call |
| `error.code !== 'CALL_ALREADY_ACTIVE'` | Any other error: show a message and stop |
| `await this.api.active()` | Someone else started first, so find their call and join it |

After this, `start` calls `this.join()`.

### A3. The HTTP request

[api.ts:44](../../packages/calls-ui/api.ts#L34-L82)

```ts
response = await (send ?? fetch)(base + path, {
  method,
  signal: extra.signal ?? AbortSignal.timeout(10000),
  credentials: 'omit',
  cache: 'no-store',
  keepalive: extra.keepalive,
  headers: {
    Authorization: 'Bearer ' + (await session.access()),
    ...(extra.body ? { 'Content-Type': 'application/json' } : {}),
    ...(extra.key ? { 'Idempotency-Key': extra.key } : {}),
  },
  body: extra.body ? JSON.stringify(extra.body) : undefined,
});
```

| Code | Meaning and reason |
| --- | --- |
| `send ?? fetch` | Use the function given by a test, or the browser's own `fetch` |
| `base + path` | `/v1/groups/<groupId>/calls` plus the rest |
| `AbortSignal.timeout(10000)` | Give up after 10 seconds |
| `credentials: 'omit'` | Do not send cookies; this request uses the Bearer token |
| `cache: 'no-store'` | The browser must not keep a copy |
| `'Bearer ' + ...` | Put the JWT in the header |
| `session.access()` | Return the current token, or refresh it if it expires within 30 seconds |
| `...(x ? {...} : {})` | Add this header only when it is needed |
| `'Idempotency-Key'` | Lets the server recognise a repeated request |
| `JSON.stringify` | Turn the object into text to send |

### A4. The JWT check

[requests.ts:79](../../packages/member-auth/requests.ts#L79-L113)

```ts
if (!request.url.startsWith('/v1/') || request.method === 'OPTIONS') return;
if (exempt.includes(request.routeOptions.url ?? '')) return;
const token = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')?.[1];
```

| Code | Meaning and reason |
| --- | --- |
| `startsWith('/v1/')` | Health checks such as `/healthz` need no login |
| `'OPTIONS'` | The browser's CORS check request carries no token |
| `exempt.includes(...)` | The LiveKit webhook proves itself with a signature instead |
| `/^Bearer ([^\s]+)$/` | The header must be `Bearer`, one space, then text with no spaces |
| `.exec(...)?.[1]` | Take the part inside `( )`, which is the token. If there is no match, the result is `undefined` |

```ts
if (!token || token.length > 8192) throw new Error('Missing member token');
```

No token, or a suspiciously long one, is refused. The `catch` block turns this into a **401** response, and the route handler never runs.

```ts
const actor = await (await ready).member.verify(token);
await status.check(actor.userId, actor.sessionId);
principals.set(request, actor);
```

| Code | Meaning and reason |
| --- | --- |
| `await ready` | Wait until the public key has loaded |
| `.member.verify(token)` | Check signature, expiry, issuer and audience |
| `status.check(...)` | Ask Identity over gRPC whether this login is still active |
| `principals.set(request, actor)` | Remember the user for this request. `principals` is a `WeakMap`, so the entry can disappear when the request is gone |

### A5. The route

[calls/routes.ts:181](../../services/calls/src/routes.ts#L162-L202)

```ts
app.post(base, async (request, reply) => {
  reply.header('Cache-Control', 'no-store');
  const { actor, groupId } = await member(request, true);
  const body = request.body as { mode?: unknown } | undefined;

  if (!body || Object.keys(body).length !== 1 || (body.mode !== 'audio' && body.mode !== 'video')) {
    return fail(400, 'INVALID_REQUEST');
  }
```

| Code | Meaning and reason |
| --- | --- |
| `app.post(base, ...)` | Handle POST on `/v1/groups/:groupId/calls` |
| `member(request, true)` | Check the group ID, then ask Groups about this user. `true` means the group must have enough members |
| `mode?: unknown` | We do not trust the input's type yet |
| `Object.keys(body).length !== 1` | Exactly one field is allowed; extra fields are refused |
| `fail(400, ...)` | Throws an error that becomes a 400 response |

```ts
const call = await startCall(pool, rooms, actor, {
  groupId,
  mode: body.mode,
  key: retryKey(request),
  requestId: request.id,
});

return reply.code(201).send(call);
```

`pool` is the database, `rooms` is LiveKit and `actor` is the user. `201` means created.

### A6. Asking Groups

[calls/membership.ts:49](../../services/calls/src/membership.ts#L47-L70)

```ts
client.CheckMembership(
  { groupId, userId },
  { deadline: Date.now() + 1200 },
  (error: grpc.ServiceError | null, member: Member) => {
```

| Code | Meaning and reason |
| --- | --- |
| `client.CheckMembership` | Looks like a normal function, but runs in the Groups service |
| `{ groupId, userId }` | The request message from the proto |
| `deadline` | Give up after 1.2 seconds |
| `(error, member) =>` | Runs when the answer arrives |

An unknown group becomes 404. Any other failure becomes 503: if we cannot check, we do not allow.

On the other side, [groups/membership.ts:26](../../services/groups/src/membership.ts#L22-L45) runs one SQL query:

| SQL | Meaning |
| --- | --- |
| `LEFT JOIN memberships m` | Return the group even if the user is not in it |
| `WHEN g.is_disabled THEN 0` | A disabled group gives nobody a role |
| `'owner' THEN 2 ... 'member' THEN 1 ELSE 0` | These numbers match the enum in the proto |
| `count(*) ... >= groupMin AS enough` | Does the group have enough members? (Shortened here) |

`active: !!row.role` turns 0 into false, and 1 or 2 into true.

### A7. Saving the call

[calls.ts:240](../../services/calls/src/calls.ts#L231-L304)

```ts
const retry = await receipt(db, actor.userId, 'start', key, [groupId, mode]);

if (retry.callId) {
  const call = (await db.query<CallRow>('SELECT * FROM calls WHERE id=$1', [retry.callId])).rows[0];

  return callView(db, call, actor.userId);
}
```

Have we seen this idempotency key before? If yes, return the same call instead of creating another.

```ts
if (!policy.settings.enabled) return fail(403, 'CALLS_DISABLED');
```

An admin can turn calls off without a code change.

```ts
await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['calls:group:' + groupId]);
```

Lock this group's name until the transaction ends. If two members press start together, the second waits here. `hashtext` turns the text into the number the lock needs.

```ts
if (live && !live.expired) return fail(409, 'CALL_ALREADY_ACTIVE');
if (live) await endInTransaction(db, live, 'expired', requestId);
```

A live call blocks a new one. An old call past its time limit is ended first.

Then the code inserts the call as `ringing` and continues:

```ts
await retry.save(call.id);
await queueEvent(db, 'call.ringing', call, requestId);
```

Remember the retry key, and write the event into the outbox. Both are part of this transaction.

```ts
try {
  await liveKit.createRoom(call.id, call.max_participants);
} catch {
  return fail(503, 'DEPENDENCY_UNAVAILABLE');
}
```

Create the video room before `COMMIT`. If this fails, `fail` throws, everything rolls back and no phone rings.

**A fair criticism:** the group lock is held during a network call. The 3-second LiveKit timeout limits how long.

## B. Joining the call

[calls.ts:327](../../services/calls/src/calls.ts#L318-L372)

```ts
const call = await lockCall(db, groupId, callId);

if (call.status === 'ended' || call.expires_at.getTime() <= Date.now()) {
  return fail(409, 'CALL_ENDED');
}
```

`lockCall` uses `FOR UPDATE`, so joins on one call happen one at a time and the count below is correct.

```ts
if (!present.mine && present.total >= call.max_participants) return fail(409, 'CALL_FULL');
```

The call is full, unless you are already in it and only reconnecting.

```sql
INSERT INTO call_participants(call_id,user_id) VALUES($1,$2)
ON CONFLICT(call_id,user_id) DO UPDATE SET left_at=NULL,joined_at=now(),last_seen_at=now()
```

Add the person. If they were here before, clear `left_at` to mark them present again.

When two people have joined, the status changes from `ringing` to `active`. Then the transaction commits.

```ts
return liveKit.grant(actor.userId, callId);
```

Now the token is signed. In [livekit.ts:120](../../services/calls/src/livekit.ts#L119-L132):

```ts
const token = new SignJWT({ video })
  .setProtectedHeader({ alg: 'HS256' })
  .setIssuer(config.apiKey)
  .setNotBefore(now)
  .setExpirationTime(now + seconds);

if (subject) token.setSubject(subject);

return token.sign(secret);
```

| Code | Meaning |
| --- | --- |
| `{ video }` | The permissions: which room, and what this person may do |
| `HS256` | Signed with the secret we share with LiveKit |
| `setIssuer(config.apiKey)` | Tells LiveKit which key pair made it |
| `setNotBefore(now)` | Not valid before now |
| `setExpirationTime(now + seconds)` | Join tokens last 60 seconds; our own server calls to LiveKit use 30 |
| `setSubject(subject)` | The user ID, shown in the room as their identity |

**Why does the call not stop after 60 seconds?** The token is checked when connecting. After that, the open connection continues. Our sweeper and the call's time limit decide when it ends.

The browser then connects with [web-room.ts:67](../../packages/calls-ui/web-room.ts#L65-L101):

```ts
connect: (url, token) => room.connect(url, token),
```

`createLocalAudioTrack()` asks for microphone permission, and `publishTrack(track)` sends it to the others. If permission is refused, the user can still listen.

### Leaving and ending

| Action | Who | Result |
| --- | --- | --- |
| Decline | Someone not in the call | Stops ringing on all their devices; others continue |
| Leave | A participant | Sets `left_at`; if nobody remains, the call ends |
| End | The person who started it, or the group owner | Ends it for everyone |

The check for End is one line in [calls.ts:442](../../services/calls/src/calls.ts#L438-L445):

```ts
if (call.started_by !== actor.userId && actor.member.role !== 2) return fail(403, 'END_DENIED');
```

## C. Logging in

### C1. Asking for a code

[registration/service.ts:34](../../services/identity/src/registration/service.ts#L33-L44)

```ts
const key = emailKey(email);
return this.repository.transaction(key, async (transaction) => {
  const issued = this.otp.issue(key, await transaction.findChallenge(key));
  if (!issued.issued) return issued;
  await transaction.saveChallenge(key, issued.challenge);
```

| Code | Meaning and reason |
| --- | --- |
| `emailKey(email)` | Put the email in one standard form |
| `transaction(key, ...)` | Work on one email at a time |
| `findChallenge(key)` | Is there an earlier code? |
| `otp.issue(...)` | Refuse within 60 seconds, otherwise make a new code |
| `saveChallenge(...)` | Save the hash and expiry, never the code itself |

### C2. Checking the code

[registration/service.ts:78](../../services/identity/src/registration/service.ts#L66-L139)

```ts
const decision = this.otp.verify(key, code, challenge);
if (!decision.verified) {
  if (challenge && challenge.failedAttempts !== failuresBefore) {
    await transaction.saveAttempts(key, challenge.failedAttempts);
  }
  return undefined;
}
```

A wrong code adds one to the failed count. It uses `return`, not `throw`, because `throw` would roll back and lose the count. An attacker could then guess forever.

```ts
let account = await transaction.findAccount(key);
if (!account) {
  const validProfile = this.requireProfile(profile);
```

First time here? Then a name, date of birth, region and consent are needed, and the age is checked before an account is made.

```ts
const result = await session({ ...account, emailVerified: true }, transaction);
...
await transaction.consumeChallenge(key);
return result;
```

Create the session and tokens, then mark the code as used. Account, session and used code are saved together or not at all.

### C3. Signing the JWT

[tokens.ts:55](../../services/identity/src/sessions/tokens.ts#L53-L77)

```ts
const issuedAt = Math.floor(this.now() / 1000);
```

JavaScript time is in milliseconds. JWT time is in seconds, so divide by 1000 and drop the fraction.

```ts
.setAudience(this.configuration.audience + (waiting ? ':waiting' : ''))
.setSubject(identity.accountId)
.setJti(randomUUID())
.setIssuedAt(issuedAt)
.setExpirationTime(issuedAt + this.lifetimeSeconds)
.sign(this.configuration.privateKey);
```

| Code | Field | Meaning |
| --- | --- | --- |
| `setAudience` | `aud` | Who should accept it; teens waiting for a parent get a different one |
| `setSubject` | `sub` | The account ID |
| `setJti` | `jti` | A new random ID for this token |
| `setIssuedAt` | `iat` | Made now |
| `setExpirationTime` | `exp` | 900 seconds later by default, which is 15 minutes |
| `sign` | signature | Uses the private key that only Identity has |

### C4. Keeping the user logged in

[session.ts:179](../../packages/member-ui/session.ts#L175-L200)

```ts
if (!force && currentIdentity && currentIdentity.expiresAt > Date.now() + 30_000) return this.token;
if (!this.refreshing) {
```

- More than 30 seconds left: use the current token.
- Otherwise refresh. `this.refreshing` holds the one refresh already running, so five requests at once share it.

**Why does sharing matter?** A refresh token works once. If five requests each used it, the server would think it was stolen and end the login.

The web app keeps the access token only in memory, not in `localStorage`. After a page refresh, it uses the secure cookie to get a new one.

## D. Sending an event-call request over gRPC

[events/calls.ts:27](../../services/events/src/calls.ts#L23-L87)

```ts
this.client = new grpc.Client(address, grpc.credentials.createSsl(
  readFileSync(tls.caPath), readFileSync(tls.keyPath), readFileSync(tls.certPath),
));
```

Three files, in this order: the CA used to check the server, our private key, and our certificate. Sending our own certificate is what makes this mTLS.

```ts
const service = loadSync('docs v2/internal.proto', { enums: String, defaults: true })[
  'circleup.internal.v1.CallControlService'
] as grpc.ServiceDefinition;
```

Read the proto file and pick one service by its full name: package, then service. `enums: String` gives names instead of numbers, and `defaults: true` fills in fields that were not sent.

```ts
if (error.code === grpc.status.ALREADY_EXISTS) return reject(Error('call_already_active'));
```

`reject` makes the caller's `await` throw. `resolve` would make it return a value.

```ts
const expiresAtUnixMs = Number(result.expiresAtUnixMs.toString());

if (!Number.isSafeInteger(expiresAtUnixMs)) return reject(Error('calls_unavailable'));
```

A 64-bit proto number can be too big for a JavaScript number, so it arrives as a special object. We convert it and check that nothing was lost.
