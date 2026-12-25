import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { startCall } from './calls.js';
import type { LiveKit } from './livekit.js';
import { requireMember, type Membership } from './membership.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fingerprint = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i;

export interface StartEventCallRequest {
  groupId: string;
  eventId: string;
  actorId: string;
  idempotencyKey: string;
  video: boolean;
}

export interface EventCall {
  callId: string;
  expiresAtUnixMs: number;
}

export interface ControlConfig {
  host: string;
  port: number;
  tlsDirectory: string;
  /** SHA-256 fingerprint of the only certificate that may call this server. */
  eventsFingerprint: string;
}

/** Read the private listener settings; without the Events fingerprint it stays off. */
export function controlConfig(): ControlConfig | undefined {
  const eventsFingerprint = process.env.CALLS_CONTROL_EVENTS_FINGERPRINT;

  if (!eventsFingerprint) return undefined;
  if (!fingerprint.test(eventsFingerprint)) {
    throw new Error('CALLS_CONTROL_EVENTS_FINGERPRINT must be a SHA-256 certificate fingerprint');
  }

  const port = Number(process.env.CALLS_CONTROL_PORT ?? 9109);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('CALLS_CONTROL_PORT must be a port number');
  }

  const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';

  return {
    host: local ? '127.0.0.1' : '0.0.0.0',
    port,
    tlsDirectory: process.env.CALLS_CONTROL_TLS_DIR ?? '/run/tls',
    eventsFingerprint,
  };
}

/** Build the action that starts a group call for an event, on behalf of a current member. */
export function eventCallStarter(
  pool: Pool,
  rooms: LiveKit,
  membership: Membership,
) {
  return async (request: StartEventCallRequest): Promise<EventCall> => {
    const groupId = request.groupId.toLowerCase();
    const eventId = request.eventId.toLowerCase();
    const userId = request.actorId.toLowerCase();

    // Events is trusted to name the person, but Groups still decides if they belong.
    const member = await requireMember(membership, groupId, userId, true);

    const call = await startCall(pool, rooms, { userId, member }, {
      groupId,
      mode: request.video ? 'video' : 'audio',
      // The prefix keeps event retries apart from each other and from calls started in the app.
      key: `event:${eventId}:${request.idempotencyKey}`,
      requestId: randomUUID(),
    });

    return {
      callId: call.id,
      expiresAtUnixMs: Date.parse(call.expiresAt),
    };
  };
}

/** Check the shape of a request before any database or Groups work. */
function validRequest(request: StartEventCallRequest): boolean {
  const { groupId, eventId, actorId, idempotencyKey } = request;

  return [groupId, eventId, actorId].every(id => uuid.test(id)) &&
    idempotencyKey.length >= 16 &&
    idempotencyKey.length <= 512;
}

/** Translate a Calls error into a gRPC status, without internal details. */
function rpcError(error: unknown): { code: grpc.status; message: string } {
  const { statusCode, code } = error as { statusCode?: number; code?: string };

  if (code === 'CALL_ALREADY_ACTIVE' || code === 'CIRCLE_BUSY') {
    return { code: grpc.status.ALREADY_EXISTS, message: code };
  }
  if (code === 'IDEMPOTENCY_CONFLICT') return { code: grpc.status.FAILED_PRECONDITION, message: code };
  if (statusCode === 403) return { code: grpc.status.PERMISSION_DENIED, message: code ?? 'FORBIDDEN' };
  if (statusCode === 404) return { code: grpc.status.NOT_FOUND, message: code ?? 'NOT_FOUND' };

  return { code: grpc.status.UNAVAILABLE, message: 'DEPENDENCY_UNAVAILABLE' };
}

/** Start the private server that lets only the Events service start calls. */
export async function startControl(
  start: (request: StartEventCallRequest) => Promise<EventCall>,
  config: ControlConfig,
): Promise<{ port: number; close(): void }> {
  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.CallControlService'
  ] as grpc.ServiceDefinition;
  const server = new grpc.Server();

  /** Any certificate from our authority can connect, so the exact one is checked too. */
  function fromEvents(call: grpc.ServerUnaryCall<StartEventCallRequest, EventCall>): boolean {
    const presented = call.getAuthContext().sslPeerCertificate?.fingerprint256;

    return presented?.toUpperCase() === config.eventsFingerprint.toUpperCase();
  }

  server.addService(service, {
    /** Check the caller, then the request, then start the call. */
    StartEventCall: async (
      call: grpc.ServerUnaryCall<StartEventCallRequest, EventCall>,
      done: grpc.sendUnaryData<EventCall>,
    ) => {
      if (!fromEvents(call)) {
        return done({ code: grpc.status.PERMISSION_DENIED, message: 'SERVICE_NOT_ALLOWED' });
      }

      if (!validRequest(call.request)) {
        return done({ code: grpc.status.INVALID_ARGUMENT, message: 'INVALID_REQUEST' });
      }

      try {
        done(null, await start(call.request));
      } catch (error) {
        done(rpcError(error));
      }
    },
  });

  /** Read one certificate file from the configured server directory. */
  const read = (name: string) => readFileSync(join(config.tlsDirectory, name));

  const credentials = grpc.ServerCredentials.createSsl(
    read('ca.pem'),
    [{ private_key: read('key.pem'), cert_chain: read('cert.pem') }],
    true,
  );

  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(`${config.host}:${config.port}`, credentials, (error, bound) => {
      if (error) reject(error);
      else resolve(bound);
    });
  });

  return { port, close: () => server.forceShutdown() };
}
