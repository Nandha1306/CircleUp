import { createHash } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';

/** What a client needs to join a room: server address, token and expiry. */
export interface RoomGrant {
  signalingUrl: string;
  token: string;
  expiresAt: string;
}

/** One message from LiveKit about a room, after its signature was checked. */
export interface RoomEvent {
  type: string;
  room: string;
  userId?: string;
  /** Why a person disconnected, in LiveKit's own words. */
  reason?: string;
  at: Date;
}

/** The only LiveKit operations Calls needs, so tests can supply a fake. */
export interface LiveKit {
  createRoom(room: string, maxParticipants: number): Promise<void>;
  deleteRoom(room: string): Promise<void>;
  listParticipants(room: string): Promise<string[]>;
  removeParticipant(room: string, identity: string): Promise<void>;
  grant(userId: string, room: string): Promise<RoomGrant>;
  /** Return the message, or undefined when it is not really from our LiveKit server. */
  readWebhook(body: Buffer, authorization?: string): Promise<RoomEvent | undefined>;
}

/** Settings for reaching the LiveKit server. */
export interface LiveKitConfig {
  apiUrl: string;
  apiKey: string;
  apiSecret: string;
  signalingUrl: string;
}

// A join token works for one minute only.
const JOIN_SECONDS = 60;

/** The parts of a LiveKit API reply that are used here. */
type TwirpResult = { code?: string; participants?: { identity: string }[] };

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

/** Check LiveKit's signature, which also covers a hash of the exact body, and read the message. */
export function webhookReader({ apiKey, apiSecret }: Pick<LiveKitConfig, 'apiKey' | 'apiSecret'>) {
  const secret = new TextEncoder().encode(apiSecret);

  return async (body: Buffer, authorization?: string): Promise<RoomEvent | undefined> => {
    try {
      const { payload } = await jwtVerify(authorization ?? '', secret, {
        algorithms: ['HS256'],
        issuer: apiKey,
        requiredClaims: ['exp'],
        clockTolerance: 5,
      });

      // Join tokens use the same secret but carry no body hash, so they fail here.
      if (payload.sha256 !== createHash('sha256').update(body).digest('base64')) return undefined;

      const event = JSON.parse(body.toString('utf8')) as {
        event?: string;
        createdAt?: string | number;
        room?: { name?: string };
        participant?: { identity?: string; disconnectReason?: string };
      };

      const at = new Date(Number(event.createdAt) * 1000);

      if (typeof event.event !== 'string' || Number.isNaN(at.getTime())) return undefined;

      return {
        type: event.event,
        room: String(event.room?.name ?? ''),
        userId: event.participant?.identity,
        reason: event.participant?.disconnectReason,
        at,
      };
    } catch {
      return undefined;
    }
  };
}

/** Create the real adapter: signed tokens plus Twirp (JSON over HTTP) room calls. */
export function liveKit(config: LiveKitConfig, timeoutMs = 3000): LiveKit {
  const secret = new TextEncoder().encode(config.apiSecret);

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

  return {
    readWebhook: webhookReader(config),

    /** Create the room up front, because the server never creates rooms on join. */
    async createRoom(room, maxParticipants) {
      await twirp(
        'CreateRoom',
        { roomCreate: true },
        {
          name: room,
          max_participants: maxParticipants,
          empty_timeout: 90,
          departure_timeout: 60,
        },
      );
    },

    /** Delete the room and disconnect everyone in it. */
    async deleteRoom(room) {
      await twirp('DeleteRoom', { roomCreate: true }, { room });
    },

    /** List the identities currently connected to the room. */
    async listParticipants(room) {
      const result = await twirp('ListParticipants', { roomAdmin: true, room }, { room });

      return (result.participants ?? []).map(item => item.identity);
    },

    /** Disconnect one identity from the room. */
    async removeParticipant(room, identity) {
      await twirp('RemoveParticipant', { roomAdmin: true, room }, { room, identity });
    },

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
  };
}
