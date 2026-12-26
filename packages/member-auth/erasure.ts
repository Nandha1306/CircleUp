import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import type { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { memberMode } from './requests.js';

const PASS_EVERY_MS = 60_000;
const DEADLINE_MS = 5_000;

/** One account a service still has to erase; Identity sends the email to Groups only. */
export interface DueMember {
  userId: string;
  email: string;
}

/** The two Identity calls an erasure pass needs. */
export interface ErasureClient {
  list(service: string): Promise<DueMember[]>;
  confirm(service: string, userId: string): Promise<void>;
  close(): void;
}

/** Call Identity's private erasure API with the same mTLS settings as session checks. */
export function erasureClient(): ErasureClient {
  const directory = process.env.MEMBER_IDENTITY_TLS_DIR ?? '/run/tls';

  const client = new grpc.Client(
    process.env.MEMBER_IDENTITY_TARGET ?? 'identity:9101',
    grpc.credentials.createSsl(
      readFileSync(join(directory, 'ca.pem')),
      readFileSync(join(directory, 'key.pem')),
      readFileSync(join(directory, 'cert.pem')),
    ),
  );

  const methods = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.AccountErasureService'
  ] as grpc.ServiceDefinition;

  /** Run one unary call with a deadline. */
  function call<T>(name: string, request: object): Promise<T> {
    const method = methods[name] as grpc.MethodDefinition<object, T>;

    return new Promise<T>((resolve, reject) => {
      client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        { deadline: Date.now() + DEADLINE_MS },
        (error, value) => (error ? reject(error) : resolve(value as T)),
      );
    });
  }

  return {
    /** An empty list arrives without the field at all. */
    async list(service) {
      const reply = await call<{ erasures?: { userId: string; email?: string }[] }>(
        'ListErasures',
        { service },
      );

      return (reply.erasures ?? []).map(({ userId, email }) => ({ userId, email: email ?? '' }));
    },
    /** Tell Identity this service holds nothing more about the account. */
    async confirm(service, userId) {
      await call('ConfirmErasure', { service, userId });
    },
    close: () => client.close(),
  };
}

/** Erase every due account once; an account is confirmed only after its erasure succeeded. */
export async function erasurePass(
  client: Pick<ErasureClient, 'list' | 'confirm'>,
  service: string,
  erase: (member: DueMember) => Promise<void>,
  warn: (message: string) => void = message => console.warn(message),
): Promise<void> {
  let due: DueMember[];

  try {
    due = await client.list(service);
  } catch {
    warn('Account erasure list unavailable; will retry');
    return;
  }

  for (const member of due) {
    try {
      await erase(member);
      await client.confirm(service, member.userId);
    } catch {
      // The error is not logged: database messages can carry ids or emails.
      warn('Account erasure failed; will retry');
    }
  }
}

/** In real member mode, pull and run due erasures every minute until the app closes. */
export function startErasure(
  app: FastifyInstance,
  service: string,
  erase: (member: DueMember) => Promise<void>,
): void {
  if (!memberMode()) return;

  let client: ErasureClient | undefined;
  let running: Promise<void> | undefined;

  /** Report a failed pass through the service's own log. */
  const warn = (message: string) => app.log.warn(message);

  const timer = setInterval(() => {
    // Skip the tick while the previous pass is still working.
    running ??= Promise.resolve()
      // Created here so bad certificates or an unreachable Identity never stop the service.
      .then(() => erasurePass((client ??= erasureClient()), service, erase, warn))
      .catch(() => warn('Account erasure unavailable; will retry'))
      .finally(() => {
        running = undefined;
      });
  }, PASS_EVERY_MS);

  timer.unref();

  app.addHook('onClose', async () => {
    clearInterval(timer);
    await running;
    client?.close();
  });
}
