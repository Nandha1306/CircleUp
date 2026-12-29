import {
  Client,
  credentials,
  loadPackageDefinition,
  type ServiceClientConstructor,
  type ServiceError,
} from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';

const uuidPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

type GuardianClient = Client & {
  listParents(
    input: { childId: string },
    options: { deadline: Date },
    callback: (error: ServiceError | null, result?: { parents?: { id?: string }[] }) => void,
  ): unknown;
};

type ProfileClient = Client & {
  findAccountByEmail(
    input: { email: string },
    options: { deadline: Date },
    callback: (error: ServiceError | null, result?: { userId?: string }) => void,
  ): unknown;
};

/** Identity lookups allowed for Notifications: current parents and an account ID by invite email. */
export class IdentityActivityGrpc {
  private readonly guardians: GuardianClient;
  private readonly profiles: ProfileClient;

  constructor(options: { address: string; caPath: string; certPath: string; keyPath: string }) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(options.address)) throw Error('Invalid Identity address');
    const definition = loadSync('docs v2/internal.proto', {
      longs: String,
      enums: String,
      defaults: true,
      oneofs: true,
    });
    const services = loadPackageDefinition(definition) as unknown as {
      circleup: {
        internal: {
          v1: {
            GuardianshipService: ServiceClientConstructor;
            ProfileService: ServiceClientConstructor;
          };
        };
      };
    };
    const tls = credentials.createSsl(
      readFileSync(options.caPath),
      readFileSync(options.keyPath),
      readFileSync(options.certPath),
    );

    this.guardians = new services.circleup.internal.v1.GuardianshipService(
      options.address,
      tls,
    ) as unknown as GuardianClient;
    this.profiles = new services.circleup.internal.v1.ProfileService(
      options.address,
      tls,
    ) as unknown as ProfileClient;
  }

  /** Return current parent IDs only; do not expose Identity's display names to the inbox worker. */
  async parents(childId: string): Promise<string[]> {
    if (!uuidPattern.test(childId)) throw Error('Invalid child ID');

    const result = await new Promise<{ parents?: { id?: string }[] }>((resolve, reject) => {
      this.guardians.listParents(
        { childId },
        { deadline: new Date(Date.now() + 1200) },
        (error, response) => error || !response
          ? reject(Error('Parent lookup unavailable'))
          : resolve(response),
      );
    });

    const ids = (result.parents ?? []).map(parent => parent.id);
    if (ids.some(id => typeof id !== 'string' || !uuidPattern.test(id))) {
      throw Error('Invalid parent response');
    }

    return [...new Set(ids as string[])];
  }

  /** Resolve only active accounts; unknown invite addresses stay out of the inbox. */
  async accountForEmail(email: string): Promise<string | undefined> {
    if (typeof email !== 'string' || email.length > 320) throw Error('Invalid invite email');

    const result = await new Promise<{ userId?: string }>((resolve, reject) => {
      this.profiles.findAccountByEmail(
        { email },
        { deadline: new Date(Date.now() + 1200) },
        (error, response) => error || !response
          ? reject(Error('Account lookup unavailable'))
          : resolve(response),
      );
    });
    if (!result.userId) return undefined;
    if (!uuidPattern.test(result.userId)) throw Error('Invalid account response');

    return result.userId;
  }

  /** Fail worker startup if either narrowly scoped Identity method is unavailable. */
  async ready(): Promise<void> {
    await Promise.all([this.guardians, this.profiles].map(client =>
      new Promise<void>((resolve, reject) => client.waitForReady(
        new Date(Date.now() + 2000),
        error => error ? reject(Error('Identity notification lookup unavailable')) : resolve(),
      ))));
  }

  close(): void {
    this.guardians.close();
    this.profiles.close();
  }
}
