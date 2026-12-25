import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { readFileSync } from 'node:fs';
import { uuid } from './auth.js';
import { parseCursor } from '../../../packages/realtime-client/protocol.js';
import {
  domainPolicyEvent,
  type DomainPolicyEvent
} from '../../../packages/events/contract.js';

export { parseCursor } from '../../../packages/realtime-client/protocol.js';

/** Why a client should reload a group. */
export type InvalidationKind =
  'membership.changed' | 'share.stopped' | 'snapshot.changed';

/** One invalidation with the cursor that points at it. */
export interface ReplayEvent {
  id: string;
  groupId: string;
  kind: InvalidationKind;
  cursor: string;
}

/** A batch of events; resync means the client must reload a full snapshot. */
export interface ReplayPage {
  cursor: string;
  events: ReplayEvent[];
  more: boolean;
  resync: boolean;
}

/** What the socket needs from replay storage. */
export interface ReplayStore {
  read(groupId: string, cursor?: string): Promise<ReplayPage>;
  append?(groupId: string, id: string, kind: InvalidationKind): Promise<void>;
  policyEvents?(region?: string, organization?: string): Promise<string[]>;
}

/** One event as kept in Valkey. */
interface StoredEvent {
  id: string;
  kind: InvalidationKind;
  seq: number;
  at: number;
}

/** The per-group document: sequence numbers and retained events. */
interface History {
  generation: string;
  last: number;
  floor: number;
  events: StoredEvent[];
}

// One bounded document per group makes append/dedup/trim atomic across processes.
// This is disposable replay storage, never the producer's unacknowledged stream.
const update = `
local raw=redis.call('GET',KEYS[1])
local state=raw and cjson.decode(raw) or {generation=ARGV[1],last=0,floor=0,events={}}
local time=redis.call('TIME')
local now=tonumber(time[1])*1000+math.floor(tonumber(time[2])/1000)
local ttl=tonumber(ARGV[2])
while #state.events>0 and state.events[1].at<=now-ttl do
  state.floor=table.remove(state.events,1).seq
end
if ARGV[3]=='append' then
  local duplicate=false
  for _,event in ipairs(state.events) do if event.id==ARGV[4] then duplicate=true end end
  if not duplicate then
    state.last=state.last+1
    table.insert(state.events,{id=ARGV[4],kind=ARGV[5],seq=state.last,at=now})
    while #state.events>tonumber(ARGV[6]) do state.floor=table.remove(state.events,1).seq end
  end
end
local body=cjson.encode(state)
if not raw or ARGV[3]=='append' then redis.call('SET',KEYS[1],body,'PX',ttl)
else redis.call('SET',KEYS[1],body,'KEEPTTL') end
return body`;

/** Own bounded cache history; reset/expiry explicitly forces snapshot recovery. */
export class ValkeyReplay implements ReplayStore {
  private readonly client: Redis;

  /** Defaults retain at most 15 minutes/1000 invalidations, with 100-event pages. */
  constructor(
    url: string,
    private readonly ttlMs = 900_000,
    private readonly limit = 1000
  ) {
    const address = new URL(url);

    const local =
      process.env.REALTIME_LOCAL_FIXTURE === '1' &&
      process.env.NODE_ENV !== 'production' &&
      ['127.0.0.1', 'localhost'].includes(address.hostname);

    if (address.protocol !== 'rediss:' && !(local && address.protocol === 'redis:')) {
      throw new Error('Replay requires TLS');
    }

    if (
      !Number.isSafeInteger(ttlMs) ||
      ttlMs < 50 ||
      ttlMs > 3_600_000 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 1000
    ) {
      throw new Error('Invalid replay bounds');
    }

    this.client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      retryStrategy: () => null,
      maxRetriesPerRequest: 0,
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

  /** Recover connections explicitly without hiding writes in an offline queue. */
  async ready(): Promise<void> {
    if (['wait', 'end'].includes(this.client.status)) await this.client.connect();
    await this.client.ping();
  }

  /** Validate group identity before interpolating the cache namespace. */
  private async history(
    groupId: string,
    event?: { id: string; kind: InvalidationKind }
  ): Promise<History> {
    if (!uuid.test(groupId)) throw new Error('Invalid replay group');
    groupId = groupId.toLowerCase();
    await this.ready();

    const raw = await this.client.eval(
      update,
      1,
      `realtime:replay:{${groupId}}`,
      randomUUID(),
      this.ttlMs,
      event ? 'append' : 'read',
      event?.id ?? '',
      event?.kind ?? '',
      this.limit
    ) as string;

    const state = JSON.parse(raw) as History;

    if (!Array.isArray(state.events)) state.events = [];

    return state;
  }

  /** Trusted internal ingress accepts metadata only; no location history or credentials are stored. */
  async append(groupId: string, id: string, kind: InvalidationKind): Promise<void> {
    if (
      !uuid.test(id) ||
      !['membership.changed', 'share.stopped', 'snapshot.changed'].includes(kind)
    ) {
      throw new Error('Invalid invalidation');
    }

    await this.history(groupId, { id: id.toLowerCase(), kind });
  }

  /** Index only event metadata. Compare revisions atomically so reclaimed older events cannot win. */
  async recordPolicy(value: DomainPolicyEvent): Promise<void> {
    const event = domainPolicyEvent(value);
    const scope = event.data.scope ?? { type: 'global' };

    const scopeKey =
      scope.type === 'global' ? 'global' : `${scope.type}:${scope.id.toLowerCase()}`;

    await this.ready();

    await this.client.eval(
      `
      local previous=redis.call('GET',KEYS[1])
      if not previous or tonumber(cjson.decode(previous).revision)<tonumber(ARGV[1]) then
        redis.call('SET',KEYS[1],ARGV[2],'PX',ARGV[3])
      end`,
      1,
      `realtime:policy:${event.source}:${scopeKey}`,
      event.data.revision,
      JSON.stringify({ id: event.id, revision: event.data.revision }),
      this.ttlMs
    );
  }

  /** The caller supplies fresh Groups RPC context, never scope headers from the socket. */
  async policyEvents(region?: string, organization?: string): Promise<string[]> {
    if (
      region && !/^[A-Z]{2}$/.test(region) ||
      organization && !uuid.test(organization))
     {
      throw new Error('Invalid policy context');
    }

    const scopes = [
      'global',
      ...(region ? [`region:${region.toLowerCase()}`] : []),
      ...(organization ? [`organization:${organization.toLowerCase()}`] : [])
    ];

    const keys = ['identity', 'groups', 'location', 'media', 'calls'].flatMap(domain =>
      scopes.map(scope => `realtime:policy:${domain}:${scope}`)
    );

    await this.ready();
    const values = await this.client.mget(...keys);

    return values
      .filter((value): value is string => value !== null)
      .map(value => {
        const event = JSON.parse(value) as { id: string };
        if (!uuid.test(event.id)) throw new Error('Invalid policy event index');
        return event.id;
      });
  }

  /** Return contiguous retained entries or a new recovery boundary; never fabricate missing history. */
  async read(groupId: string, cursor?: string): Promise<ReplayPage> {
    groupId = groupId.toLowerCase();
    const state = await this.history(groupId);
    const bookmark = cursor ? parseCursor(cursor) : undefined;
    const head = `${groupId}/${state.generation}/${state.last}`;

    if (
      !bookmark ||
      bookmark.groupId !== groupId ||
      bookmark.generation !== state.generation ||
      bookmark.sequence < state.floor ||
      bookmark.sequence > state.last
    ) {
      return { cursor: head, events: [], more: false, resync: true };
    }

    const pending = state.events.filter(event => event.seq > bookmark.sequence);
    const page = pending.slice(0, 100);

    return {
      cursor: page.length
        ? `${groupId}/${state.generation}/${page.at(-1)!.seq}`
        : cursor!,
      events: page.map(event => ({
        id: event.id,
        groupId,
        kind: event.kind,
        cursor: `${groupId}/${state.generation}/${event.seq}`
      })),
      more: pending.length > page.length,
      resync: false,
    };
  }

  /** Cache loss is recovered through snapshots; disconnect does not mutate durable producer data. */
  close(): void {
    this.client.disconnect();
  }
}
