import { setTimeout as pause } from 'node:timers/promises';
import {
  providerKey,
  processOne,
  receive,
  type Event,
  type Mailer,
  type Resolve
} from './delivery.js';

/** One stream message and the function that acknowledges it. */
export type Entry = {
  stream: 'identity.events' | 'groups.events';
  value: unknown;
  ack: () => Promise<void>;
};

// Inject a validator compiled from docs v2/valkey-events.schema.json by the stream host.
// Only subscribe to delivery events. Invalid entries remain pending for operator recovery.
export function consumer(
  valid: (value: unknown) => boolean,
  recipient: (inviteId: string) => Promise<string | undefined>
) {
  return async ({ stream, value, ack }: Entry) => {
    if (!valid(value)) throw Error('Invalid delivery envelope');
    const event = value as Event;

    if (
      event.version !== 1 ||
      stream !== event.source + '.events' ||
      !(
        event.type === 'otp.requested' && event.source === 'identity' ||
        event.type === 'invite.created' && event.source === 'groups')
      )
     {
      throw Error('Unexpected event or stream');
    }

    const member =
      event.type === 'invite.created' && event.data.channel === 'email'
        ? await recipient(event.data.inviteId)
        : undefined;

    const outcome = await receive(event, member);

    // If acknowledgement fails, a redelivery hits the unique receipt constraint.
    await ack();

    return outcome;
  };
}

// Drain due work sequentially. Short sleeps avoid busy polling on empty queues.
// The host handles database failures and restarts. Stop between sends on shutdown.
export async function runWorker(
  resolve: Resolve,
  mail: Mailer,
  signal: AbortSignal,
  kind?: Event['type'],
) {
  while (!signal.aborted) {
    if (await processOne(resolve, mail, kind) === 'idle') {
      try {
        await pause(1000, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
      }
    }
  }
}

// Direct trusted adapter for Identity's OtpDelivery interface. Select one route per
// deployment so the same OTP is never also enqueued by the stream consumer.
// Bind one adapter per delivery. The host must reuse this ID for every retry.
export function identityEmail(mail: Mailer, deliveryId: string) {
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(deliveryId)) {
    throw Error('A stable delivery UUID is required');
  }

  return {
    async send(message: {
      readonly recipient: string;
      readonly code: string;
      readonly expiresAt: number;
    }) {
      // Legacy fixture only. Production OTPs require the private Identity resolver.
      if (process.env.NODE_ENV !== 'test') throw Error('Test only');

      if (!Number.isFinite(message.expiresAt) || message.expiresAt <= Date.now()) {
        throw Error('Expired email request');
      }

      await mail.send(providerKey('otp.requested', deliveryId), {
        recipient: message.recipient,
        expiresAt: message.expiresAt,
        subject: 'Your CircleUp sign-in code',
        text: 'Your CircleUp sign-in code is ' + message.code + '. Do not share it.',
      });
    },
  };
}

// The transport must cancel blocked reads on abort. Its adapter owns the stream
// group, reclaim policy and acknowledgement. Never acknowledge a failed receipt.
export async function runDeliveryRuntime(
  host: {
    entries: (signal: AbortSignal) => AsyncIterable<Entry>;
    validate: (value: unknown) => boolean;
    recipient: (inviteId: string) => Promise<string | undefined>;
    resolve: Resolve;
    mail: Mailer;
    kind?: Event['type'];
  },
  stop: AbortSignal
) {
  const failed = new AbortController();
  const signal = AbortSignal.any([stop, failed.signal]);
  const accept = consumer(host.validate, host.recipient);

  /** Read entries one by one and record each before reading the next. */
  async function ingest() {
    for await (const entry of host.entries(signal)) {
      if (signal.aborted) return;
      await accept(entry);
    }
  }

  const tasks = [ingest(), runWorker(host.resolve, host.mail, signal, host.kind)];

  try {
    await Promise.all(tasks);
  } finally {
    failed.abort();
    await Promise.allSettled(tasks);
  }
}
