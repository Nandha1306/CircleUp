import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Longest share in a school class, whatever the ordinary limit allows. */
export const CLASS_SHARE_SECONDS = 3600;

/** What Identity says about one account; missing answers never count as yes. */
export interface AccountStatus {
  active?: boolean;
  adult?: boolean;
  teacher?: boolean;
}

/** Asks Identity about accounts over the connection used for session checks. */
export class AccountStatusClient {
  private client?: grpc.Client;
  // An adult stays an adult, so only that answer is remembered.
  private readonly adults = new Set<string>();

  /** Connect on first use, so circles that are not classes never need this. */
  private connect(): grpc.Client {
    const directory = process.env.MEMBER_IDENTITY_TLS_DIR ?? '/run/tls';
    const read = (name: string) => readFileSync(join(directory, name + '.pem'));

    return (this.client ??= new grpc.Client(
      process.env.MEMBER_IDENTITY_TARGET ?? 'identity:9101',
      grpc.credentials.createSsl(read('ca'), read('key'), read('cert')),
    ));
  }

  /** Read one account's current status; an unreachable Identity rejects. */
  status(userId: string): Promise<AccountStatus> {
    const method = (
      loadSync('docs v2/internal.proto')['circleup.internal.v1.ProfileService'] as grpc.ServiceDefinition
    ).CheckAccountStatus as grpc.MethodDefinition<{ userId: string }, AccountStatus>;

    return new Promise((resolve, reject) => {
      this.connect().makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        { userId },
        { deadline: Date.now() + 1200 },
        (error, value) => (error || !value ? reject(new Error('Account status unavailable')) : resolve(value)),
      );
    });
  }

  /** May this person's position be shown to the teacher? Adults decide alone; teens need a parent. */
  async mayShare(userId: string, parentAgreed: boolean): Promise<boolean> {
    if (parentAgreed || this.adults.has(userId)) return true;

    const adult = (await this.status(userId)).adult === true;
    if (adult && this.adults.size < 10_000) this.adults.add(userId);

    return adult;
  }

  /** Close the connection if one was opened. */
  close(): void {
    this.client?.close();
  }
}
