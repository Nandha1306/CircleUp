import { Redis } from 'ioredis';
import { readFileSync } from 'node:fs';
import { Ajv2020 as Ajv } from 'ajv/dist/2020.js';
import formats from 'ajv-formats';
import { valkeyTlsOptions } from '../../../packages/events/valkey-tls.js';
import { runDeliveryRuntime, type Entry } from './consumer.js';

const defaultGroup = 'notifications-delivery-v1';
const allStreams = ['identity.events', 'groups.events'] as const;

/** A raw stream entry: its id and a flat list of field names and values. */
type Row = [string, string[]];
const ajv = new Ajv({ strict: false });
// Static import lets esbuild bundle ajv-formats into standalone worker images.
const addFormats = formats as unknown as (instance: Ajv) => void;
addFormats(ajv);

// Compiled once; checks every event against the shared schema.
export const validate = ajv.compile(
  JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8'))
);

// The dedicated group has its own pending list. Never advance Realtime's cursor.
/** Yield delivery events from the Identity and Groups streams, one at a time. */
export async function* entries(
  url: string,
  name: string,
  signal: AbortSignal,
  kind?: 'invite.created' | 'otp.requested',
): AsyncGenerator<Entry> {
  // Separate consumer groups preserve other workers' cursors and pending work.
  const group = kind === 'invite.created' ? 'notifications-invite-emails-v1'
    : kind === 'otp.requested' ? 'notifications-otp-v1' : defaultGroup;
  const streams = kind === 'invite.created' ? ['groups.events'] as const
    : kind === 'otp.requested' ? ['identity.events'] as const : allStreams;
  const address = new URL(url);

  const fixture =
    process.env.EVENTS_LOCAL_FIXTURE === '1' &&
    process.env.NODE_ENV !== 'production' &&
    address.hostname === '127.0.0.1' &&
    address.protocol === 'redis:';

  if (!fixture && address.protocol !== 'rediss:') throw Error('TLS required');

  const tls = valkeyTlsOptions(address.protocol, address.hostname, {
    caFile: process.env.EVENTS_CA_FILE,
    certFile: process.env.EVENTS_VALKEY_CERT_FILE,
    keyFile: process.env.EVENTS_VALKEY_KEY_FILE,
  });

  const db = new Redis(url, {
    lazyConnect: true,
    maxRetriesPerRequest: 0,
    retryStrategy: () => null,
    commandTimeout: 3000,
    ...(tls ? { tls } : {}),
  });

  db.on('error', () => {}); // Do not expose credentials in transport errors.

  try {
    await db.connect();

    for (const stream of streams) {
      try {
        await db.call('XGROUP', 'CREATE', stream, group, '0', 'MKSTREAM');
      } catch (error) {
        if (!(error instanceof Error && error.message.startsWith('BUSYGROUP'))) {
          throw error;
        }
      }
    }

    const cursor = ['0-0', '0-0'];

    while (!signal.aborted) {
      for (const [index, stream] of streams.entries()) {
        if (signal.aborted) return;

        const [next, stale] = await db.call(
          'XAUTOCLAIM',
          stream,
          group,
          name,
          '60000',
          cursor[index],
          'COUNT',
          '10'
        ) as [string, Row[]];

        cursor[index] = next;

        const fresh = await db.call(
          'XREADGROUP',
          'GROUP',
          group,
          name,
          'COUNT',
          '10',
          'BLOCK',
          '250',
          'STREAMS',
          stream,
          '>'
        ) as [string, Row[]][] | null;

        for (const [id, fields] of [...stale, ...(fresh?.[0][1] ?? [])]) {
          if (signal.aborted) return;
          // Bad envelopes remain pending for investigation without blocking later rows.
          if (fields.length !== 2 || fields[0] !== 'event') continue;
          let value;

          try {
            value = JSON.parse(fields[1]);
          } catch {
            continue;
          }

          if (!validate(value)) continue;
          const envelope = value as { source: string; type: string };

          if (envelope.source + '.events' !== stream) continue;

          /** Tell Valkey this entry is fully handled. */
          const ack = async () => {
            await db.call('XACK', stream, group, id);
          };

          if (envelope.type !== 'otp.requested' && envelope.type !== 'invite.created') {
            await ack();
            continue;
          }

          yield { stream, value, ack };
        }
      }
    }
  } finally {
    db.disconnect();
  }
}

// The host supplies protected lookups and a mailer. Never fall back to a fixture.
type DeliveryAdapters = Omit<
  Parameters<typeof runDeliveryRuntime>[0],
  'entries' | 'validate'
>;

/** Connect the Valkey streams to the delivery worker. */
export function runStreamDelivery(
  url: string,
  name: string,
  adapters: DeliveryAdapters,
  stop: AbortSignal
) {
  return runDeliveryRuntime(
    {
      ...adapters,
      validate,
      entries: signal => entries(url, name, signal, adapters.kind),
    },
    stop
  );
}
