import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { liveKit, liveKitConfig } from '../services/calls/src/livekit.js';

const { LIVEKIT_TEST_URL, LIVEKIT_TEST_KEY, LIVEKIT_TEST_SECRET } = process.env;

describe.skipIf(!LIVEKIT_TEST_URL)('Calls against a real LiveKit server', () => {
  it('creates, admits, lists, removes and deletes without re-creating rooms', async () => {
    const signaling = LIVEKIT_TEST_URL!.replace(/^http/, 'ws');
    const adapter = liveKit(liveKitConfig({
      CIRCLEUP_LOCAL: '1',
      LIVEKIT_API_URL: LIVEKIT_TEST_URL,
      LIVEKIT_API_KEY: LIVEKIT_TEST_KEY,
      LIVEKIT_API_SECRET: LIVEKIT_TEST_SECRET,
      CALLS_SIGNALING_URL: signaling,
    }));
    const room = randomUUID();
    const userId = randomUUID();

    /** Ask LiveKit whether it would accept this join token. */
    const validate = async (token: string) =>
      (await fetch(`${LIVEKIT_TEST_URL}/rtc/validate?access_token=${token}`)).status;

    /** Open a signaling connection and report whether the server accepted it. */
    const connect = (token: string) =>
      new Promise<WebSocket | undefined>(resolve => {
        const socket = new WebSocket(`${signaling}/rtc?access_token=${token}&protocol=9&auto_subscribe=1`);
        socket.once('message', () => resolve(socket));
        socket.once('error', () => resolve(undefined));
        socket.once('close', () => resolve(undefined));
      });

    /** List every room on the server. */
    const roomNames = async () => {
      const token = await new SignJWT({ video: { roomList: true } })
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(LIVEKIT_TEST_KEY!)
        .setExpirationTime('30s')
        .sign(new TextEncoder().encode(LIVEKIT_TEST_SECRET));
      const response = await fetch(`${LIVEKIT_TEST_URL}/twirp/livekit.RoomService/ListRooms`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: '{}',
      });

      return ((await response.json()).rooms ?? []).map((item: { name: string }) => item.name);
    };

    await adapter.createRoom(room, 2);
    expect(await roomNames()).toContain(room);
    expect(await adapter.listParticipants(room)).toEqual([]);

    const grant = await adapter.grant(userId, room);
    expect(await validate(grant.token)).toBe(200);
    expect(await validate(grant.token.slice(0, -4) + 'AAAA')).toBe(401);

    const socket = await connect(grant.token);
    expect(socket).toBeDefined();
    expect(await adapter.listParticipants(room)).toEqual([userId]);
    await adapter.removeParticipant(room, userId);
    await adapter.removeParticipant(room, userId);
    await expect.poll(() => adapter.listParticipants(room)).toEqual([]);
    socket!.close();

    await adapter.deleteRoom(room);
    await adapter.deleteRoom(room);
    const late = await connect(grant.token);
    late?.close();
    expect(late).toBeUndefined();
    expect(await roomNames()).not.toContain(room);
    expect(await adapter.listParticipants(room)).toEqual([]);
  }, 30000);
});
