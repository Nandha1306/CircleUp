# 10. LiveKit webhooks

Previous: [Ringing and decline](09-ringing-and-decline.md) · [Index](README.md) · Next: [Starting calls for events](11-event-calls.md)

Task: CU-034. A **webhook** is a request that another program sends us when
something happens there. We do not have to keep asking.

## Before and after

| What happens in LiveKit | Before (we asked every 5 s) | Now |
| --- | --- | --- |
| A person without permission connects with an old token | removed within about 5 s | removed at once |
| A person closes the tab and our own "leave" is lost | marked left after about 30 s | after about 10–15 s |
| The room disappears | call ends after about 30 s | call ends at once |
| The connection is lost | marked left after about 30 s | the same, on purpose |

The [sweeper](05-sweeper-and-ending.md) still runs. If a message never arrives,
it repairs the state as before. Webhooks only make things faster.

## The path

LiveKit → gateway (`POST /v1/calls/livekit/webhook`) → Calls.

Calls accepts only connections with our internal certificate. LiveKit has none,
so it goes through the gateway like every other caller.

## Who is calling?

LiveKit has no member account. It signs a token with the secret that only Calls
and LiveKit know. From [livekit.ts](../../../services/calls/src/livekit.ts):

```ts
const { payload } = await jwtVerify(authorization ?? '', secret, {
  algorithms: ['HS256'],
  issuer: apiKey,
  requiredClaims: ['exp'],
  clockTolerance: 5,
});

// Join tokens use the same secret but carry no body hash, so they fail here.
if (payload.sha256 !== createHash('sha256').update(body).digest('base64')) return undefined;
```

- `jwtVerify` throws if the signature, the sender or the time is wrong.
- `a ?? b` means "use b if a is missing".
- A **hash** is a fingerprint of the body. Changing one letter gives a different one, so nobody can put a new body under an old signature.

Without the hash check, any member could use their own join token here, because
the same secret signed it.

The hash covers the exact bytes. So [webhooks.ts](../../../services/calls/src/webhooks.ts)
receives the body as a **Buffer** (raw bytes) and parses it only after the check.

## Skipping the member check safely

`installMembers` asks for a member login on every `/v1/` route. This one route is
an exception:

```ts
if (realMembers) installMembers(app, 'preHandler', [webhookPath]);
```

It is compared with the exact route path, not with the start of the URL, so no
other route can slip through.

## Why "left" does not mean left

This is the surprising part. When the LiveKit client rebuilds its connection, it
first sends the **same** "I left" message as a person who really leaves. If we
marked them left at once, the returning person would be thrown out.

```ts
UPDATE call_participants SET last_seen_at=LEAST(last_seen_at,now()-make_interval(secs=>$4))
WHERE call_id=$1 AND user_id=$2 AND left_at IS NULL AND joined_at<$3
```

The sweeper marks a person left when `last_seen_at` is 30 seconds old. We move
that time back by 20 seconds, so 10 remain. `LEAST` picks the earlier time.

Example: Ravi reconnects in 3 seconds. The sweeper sees him in the room, sets
`last_seen_at` to now, and nothing else happens. If he is gone, he is marked left
after about 10 seconds.

`joined_at<$3` protects someone who pressed Join **after** the message was sent.

## Repeated and late messages

LiveKit sends a message again when we do not answer with success. So each message
must be safe to handle twice:

| Message | Why twice is harmless |
| --- | --- |
| `participant_joined` | checks the database each time |
| `participant_left` | only moves a time; the sweeper decides |
| `room_finished` | only the first one can end the call; a room is never created twice |

An unknown room or message type gets 204 and is ignored. If the database or
LiveKit fails, the answer is 503, which asks LiveKit to try again.

## Running it locally

[livekit.yaml](../../../scripts/local/livekit.yaml) names the address. LiveKit does
not trust our test certificate, so [webhook-relay.ts](../../../scripts/local/webhook-relay.ts)
listens on port 18445 of this computer and passes the message to the gateway.
Restart the local app (`pnpm local:down`, `pnpm local:up`) to use it.

A real server needs this in its LiveKit configuration, and no relay:

```yaml
webhook:
  api_key: <the same key as LIVEKIT_API_KEY>
  urls: ["https://<gateway address>/v1/calls/livekit/webhook"]
```

## Tests

- [calls-db.test.ts](../../../tests/calls-db.test.ts): forged, expired and changed messages, a join token, reconnecting, late and repeated messages.
- [calls-web.test.ts](../../../tests/calls-web.test.ts) with `CALLS_WEBHOOK_PORT`: a real LiveKit server, a closed Chrome tab, a deleted room. Passed locally on 23 Dec 2026.
- A hand-run script on the same day used the real gateway: the call ended 0.26 s after its room was deleted.

Limit: the messages were not tested on a deployed server.

Troubleshooting: 401 `INVALID_SIGNATURE` → the key in the LiveKit configuration
differs from `LIVEKIT_API_KEY`, or the clocks differ. `failed to send webhook`
in the LiveKit log → the address cannot be reached; calls still work through the
sweeper.

Exercise: allow 15 seconds to come back instead of 10. Which value changes, and
what does the user notice?

Interview questions:

- Why does a signature alone not protect the body?
- Why keep the sweeper when webhooks work?
- Why is it dangerous to parse the body before checking it?
