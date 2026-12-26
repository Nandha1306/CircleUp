import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { RealtimeError } from './auth.js';

/** Groups' decision about one user in one group. */
export interface Membership {
  active: boolean;
  role: number;
  revision: string;
  groupFeaturesAvailable: boolean;
  region?: string;
  organizationId?: string;
}

/** What Realtime needs from a membership source. */
export interface MembershipProvider {
  check(groupId: string, userId: string): Promise<Membership>;
  ready(): Promise<void>;
  close(): void;
}

/** Bind the existing private RPC contract without reading Groups' database. */
export class MembershipClient implements MembershipProvider {
  private readonly client: grpc.Client;
  private readonly definition: grpc.MethodDefinition<unknown, unknown>;

  /** Load shared RPC serialization and retain one bounded-deadline client channel. */
  constructor(target: string, credentials: grpc.ChannelCredentials) {
    const service = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.MembershipService'
    ] as grpc.ServiceDefinition;

    this.definition = service.CheckMembership;
    this.client = new grpc.Client(target, credentials);
  }

  /** Production requires mutual TLS; insecure fixtures are restricted to loopback. */
  static configured(): MembershipClient {
    const target = process.env.REALTIME_MEMBERSHIP_TARGET ?? '';

    const local =
      process.env.REALTIME_LOCAL_FIXTURE === '1' &&
      process.env.NODE_ENV !== 'production' &&
      /^(127\.0\.0\.1|localhost):\d+$/.test(target);

    const credentials = local
      ? grpc.credentials.createInsecure()
      : grpc.credentials.createSsl(
          readFileSync(process.env.REALTIME_RPC_CA_FILE ?? '/run/tls/ca.pem'),
          readFileSync(process.env.REALTIME_RPC_KEY_FILE ?? '/run/tls/key.pem'),
          readFileSync(process.env.REALTIME_RPC_CERT_FILE ?? '/run/tls/cert.pem'),
        );

    if (!target) throw new Error('Membership target missing');

    return new MembershipClient(target, credentials);
  }

  /** Connectivity is bounded and separate from any user's authorization decision. */
  async ready(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.client.waitForReady(Date.now() + 1200, error =>
        error ? reject(error) : resolve()
      );
    });
  }

  /** Every request uses server-bound actor context and a fresh 1.2-second decision deadline. */
  async check(groupId: string, userId: string): Promise<Membership> {
    return await new Promise<Membership>((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.definition.path,
        this.definition.requestSerialize,
        this.definition.responseDeserialize,
        { groupId, userId },
        { deadline: Date.now() + 1200 },
        (error, value) => {
          if (error) {
            const denied = [
              grpc.status.NOT_FOUND,
              grpc.status.PERMISSION_DENIED
            ].includes(error.code);

            reject(
              new RealtimeError(
                denied ? 403 : 503,
                denied ? 'SUBSCRIPTION_DENIED' : 'DEPENDENCY_UNAVAILABLE'
              )
            );
          } else {
            resolve(value as Membership);
          }
        },
      );
    });
  }

  /** Release the channel during service shutdown. */
  close(): void {
    this.client.close();
  }
}
