import { createHash, randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { RealtimeError, uuid, type Actor } from './auth.js';

/** Where single-use tickets are kept. */
export interface TicketStorage {
  ready(): Promise<void>;
  save(ticket: string, actor: TicketRecord): Promise<boolean>;
  take(ticket: string): Promise<TicketRecord | undefined>;
  close(): void;
}

/** The user behind a ticket and when the ticket expires. */
export interface TicketRecord extends Actor {
  ticketExpiresAt: number;
}

/** Keep short-lived credentials separate from the durable event-stream connection. */
export class ValkeyTickets implements TicketStorage {
  private readonly client: Redis;

  /** Configure bounded transport with validated TLS or an explicit local fixture exception. */
  constructor(url: string) {
    const address = new URL(url);

    const local =
      process.env.REALTIME_LOCAL_FIXTURE === '1' &&
      process.env.NODE_ENV !== 'production' &&
      ['127.0.0.1', 'localhost'].includes(address.hostname);

    if (address.protocol !== 'rediss:' && !(local && address.protocol === 'redis:')) {
      throw new Error('Ticket storage requires TLS');
    }

    this.client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      connectTimeout: 2000,
      commandTimeout: 2000,
      ...(address.protocol === 'rediss:'
        ? {
            tls: {
              servername: address.hostname,
              rejectUnauthorized: true,
              ...(process.env.REALTIME_VALKEY_CA_FILE
                ? { ca: readFileSync(process.env.REALTIME_VALKEY_CA_FILE) }
                : {}),
            }
          }
        : {}),
    });

    this.client.on('error', () => {});
  }

  /** Readiness reconnects explicitly after an outage instead of buffering credentials. */
  async ready(): Promise<void> {
    if (['wait', 'end'].includes(this.client.status)) await this.client.connect();
    await this.client.ping();
  }

  /** Store only a digest key so a key listing does not disclose usable tickets. */
  private key(ticket: string): string {
    return `realtime:ticket:${createHash('sha256').update(ticket).digest('hex')}`;
  }

  /** SET NX prevents accidental replacement; TTL cannot exceed the access credential lifetime. */
  async save(ticket: string, actor: TicketRecord): Promise<boolean> {
    await this.ready();
    const remaining = actor.ticketExpiresAt - Date.now();

    if (remaining <= 0) return false;

    return await this.client.set(
        this.key(ticket),
        JSON.stringify(actor),
        'PX',
        remaining,
        'NX'
      ) === 'OK'
    ;
  }

  /** GETDEL is atomic across processes: exactly one racing consumer receives the value. */
  async take(ticket: string): Promise<TicketRecord | undefined> {
    await this.ready();
    const value = await this.client.getdel(this.key(ticket));

    if (!value) return undefined;
    const actor = JSON.parse(value) as TicketRecord;

    if (
      !uuid.test(actor.userId) ||
      !uuid.test(actor.sessionId) ||
      !Number.isFinite(actor.expiresAt) ||
      !Number.isFinite(actor.ticketExpiresAt)
    ) {
      throw new Error('Invalid ticket record');
    }

    return actor;
  }

  /** No unconsumed ticket is acknowledged or refreshed during shutdown. */
  close(): void {
    this.client.disconnect();
  }
}

/** Query only the Realtime-owned projection, never Identity's private tables. */
export function revocationLookup(pool: Pool): (sessionId: string) => Promise<boolean> {
  return async sessionId => {
    const result = await pool.query(
      'SELECT 1 FROM realtime.revoked_sessions WHERE session_id=$1',
      [sessionId]
    );

    return result.rowCount !== 0;
  };
}

/** Coordinate ticket policy independently from HTTP and WebSocket transport. */
export class TicketService {
  /** Keep business lifetime policy injectable while storage/revocation remain explicit dependencies. */
  constructor(
    private readonly storage: TicketStorage,
    private readonly revoked: (sessionId: string) => Promise<boolean>,
    private readonly lifetimeMs = 30_000,
  ) {
    if (!Number.isInteger(lifetimeMs) || lifetimeMs < 1000 || lifetimeMs > 60_000) {
      throw new Error('Invalid ticket lifetime');
    }
  }

  /** Expiry and the known revocation projection are checked at each protected operation. */
  async active(actor: Actor): Promise<void> {
    if (actor.expiresAt <= Date.now() || await this.revoked(actor.sessionId)) {
      throw new RealtimeError(401, 'INVALID_SESSION');
    }
  }

  /** Return the usable ticket once; expiration is capped by the original verified access token. */
  async issue(actor: Actor): Promise<{ ticket: string; expiresAt: string }> {
    await this.active(actor);
    const ticket = randomBytes(32).toString('base64url');
    const expiresAt = Math.min(actor.expiresAt, Date.now() + this.lifetimeMs);

    if (!await this.storage.save(ticket, { ...actor, ticketExpiresAt: expiresAt })) {
      throw new RealtimeError(503, 'DEPENDENCY_UNAVAILABLE');
    }

    return { ticket, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Consumption remains final even if the subsequent revocation check fails. */
  async consume(ticket: string): Promise<Actor> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
      throw new RealtimeError(401, 'INVALID_TICKET');
    }

    const actor = await this.storage.take(ticket);

    if (!actor || actor.ticketExpiresAt <= Date.now()) {
      throw new RealtimeError(401, 'INVALID_TICKET');
    }

    await this.active(actor);

    // Ticket expiry governs authentication only; authenticated sockets must retain access expiry.
    return actor;
  }
}
