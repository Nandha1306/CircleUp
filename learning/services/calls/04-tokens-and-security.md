# 04. LiveKit tokens and security

Previous: [Start and join](03-start-and-join.md) · [Index](README.md) · Next: [Sweeper](05-sweeper-and-ending.md)

Source: [livekit.ts](../../../services/calls/src/livekit.ts).

## Signing

```ts
  /** Sign a LiveKit token that carries only the given video permissions. */
  function sign(video: object, seconds: number, subject?: string): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const token = new SignJWT({ video })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(config.apiKey)
      .setNotBefore(now)
      .setExpirationTime(now + seconds);

    if (subject) token.setSubject(subject);

    return token.sign(secret);
  }
```

`HS256` signs with a shared secret. Anyone can **read** a JWT, but only a holder
of the secret can create or change one. So never put private data in it.

## The join token

```ts
    /** Issue the short join token that one user uses for one room. */
    async grant(userId, room) {
      const token = await sign(
        { roomJoin: true, room, canPublish: true, canSubscribe: true, canPublishData: false },
        JOIN_SECONDS,
        userId,
      );

      if (token.length > 512) throw new Error('Join token exceeds the contract limit');

      return {
        signalingUrl: config.signalingUrl,
        token,
        expiresAt: new Date(Date.now() + JOIN_SECONDS * 1000).toISOString(),
      };
    },
```

| Claim | Meaning |
| --- | --- |
| `sub` | the user id; LiveKit uses it as the participant identity |
| `room` | only this call's room |
| `canPublish`, `canSubscribe` | send and receive audio/video |
| `canPublishData: false` | no side-channel messages |
| `exp` | 60 seconds to connect |

No admin or create permission. The contract limits it to 512 characters.

## Server tokens

Room management uses **Twirp**: plain HTTP `POST` with JSON. Each request signs a
30-second token holding only what that method needs.

```ts
  /** Call one RoomService method with a short-lived server token. */
  async function twirp(method: string, video: object, body: object): Promise<TwirpResult> {
    const response = await fetch(`${config.apiUrl}/twirp/livekit.RoomService/${method}`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + (await sign(video, 30)),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const result = (await response.json().catch(() => ({}))) as TwirpResult;

    // A missing room or participant already is the state that was asked for.
    if (result.code === 'not_found') return {};
    if (!response.ok) throw new Error('LiveKit ' + method + ' failed');

    return result;
  }
```

## Configuration fails loudly

```ts
/** Read the LiveKit settings and stop startup if any is missing or unsafe. */
export function liveKitConfig(env: NodeJS.ProcessEnv = process.env): LiveKitConfig {
  const { LIVEKIT_API_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, CALLS_SIGNALING_URL } = env;

  if (!LIVEKIT_API_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET || !CALLS_SIGNALING_URL) {
    throw new Error(
      'LIVEKIT_API_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET and CALLS_SIGNALING_URL are required',
    );
  }

  if (LIVEKIT_API_SECRET.length < 32) {
    throw new Error('LIVEKIT_API_SECRET must be at least 32 characters');
  }

  const protocol = new URL(CALLS_SIGNALING_URL).protocol;
  const local = env.CIRCLEUP_LOCAL === '1' && env.NODE_ENV !== 'production';

  if (protocol !== 'wss:' && !(local && protocol === 'ws:')) {
    throw new Error('CALLS_SIGNALING_URL must use wss://');
  }

  return {
    apiUrl: LIVEKIT_API_URL.replace(/\/+$/, ''),
    apiKey: LIVEKIT_API_KEY,
    apiSecret: LIVEKIT_API_SECRET,
    signalingUrl: CALLS_SIGNALING_URL,
  };
}
```

`wss://` is encrypted WebSocket. Plain `ws://` is allowed only for local
development. [server.ts](../../../services/calls/src/server.ts) runs this check
before listening, so a misconfigured service does not start.

## The important limitation

**LiveKit does not cancel an issued token when you remove someone.** A removed
person could reconnect with it (and LiveKit also sends connected clients
refreshed tokens). Three things together enforce access:

1. removal disconnects them now;
2. `room.auto_create: false` means a token cannot bring back a deleted room;
3. the sweeper removes anyone connected but not recorded as joined, every 5 s.

So a removed user can reappear for a few seconds in a still-running call.

The `LiveKit` interface lists only five operations. Tests pass a fake object with
the same five, so most tests need no media server.

Previous: [Start and join](03-start-and-join.md) · [Index](README.md) · Next: [Sweeper](05-sweeper-and-ending.md)
