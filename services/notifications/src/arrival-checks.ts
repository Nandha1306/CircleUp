import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LocationArrivalEvent } from '../../../packages/events/contract.js';
import { ReminderMembership } from './reminder-membership.js';

const DEADLINE_MS = 1200;

/** Private addresses and certificates of the three services that decide about an arrival. */
export interface ArrivalCheckOptions {
  location: string;
  groups: string;
  identity: string;
  tlsDirectory: string;
  /** Only the local app needs a different certificate for Identity. */
  identityTlsDirectory?: string;
}

/** Create one mTLS client from a certificate directory. */
function connect(target: string, directory: string): grpc.Client {
  const read = (name: string) => readFileSync(join(directory, name + '.pem'));

  return new grpc.Client(
    target,
    grpc.credentials.createSsl(read('ca'), read('key'), read('cert')),
  );
}

/** Asks Location, Groups and Identity whether an arrival may still be shown to one person. */
export class ArrivalChecks {
  private readonly location: grpc.Client;
  private readonly identity: grpc.Client;
  private readonly membership: ReminderMembership;
  private readonly proto = loadSync('docs v2/internal.proto');

  constructor(options: ArrivalCheckOptions) {
    this.location = connect(options.location, options.tlsDirectory);
    this.identity = connect(options.identity, options.identityTlsDirectory ?? options.tlsDirectory);
    this.membership = new ReminderMembership(options.groups, options.tlsDirectory);
  }

  /** Send one request; any failure rejects, so the event stays queued. */
  private call<T>(client: grpc.Client, service: string, name: string, request: object): Promise<T> {
    const method = (this.proto['circleup.internal.v1.' + service] as grpc.ServiceDefinition)[
      name
    ] as grpc.MethodDefinition<object, T>;

    return new Promise((resolve, reject) => {
      client.makeUnaryRequest(
        method.path,
        method.requestSerialize,
        method.responseDeserialize,
        request,
        { deadline: Date.now() + DEADLINE_MS },
        (error, value) => (error ? reject(Error('Arrival check unavailable')) : resolve(value as T)),
      );
    });
  }

  /** True only while the share, the membership and the account are all still active. */
  async isCurrent(event: LocationArrivalEvent, userId: string): Promise<boolean> {
    const { groupId, shareId, alertId, arrivedUserId } = event.data;

    const [arrival, member, account] = await Promise.all([
      this.call<{ current: boolean }>(
        this.location,
        'LocationArrivalService',
        'CheckArrivalEventCurrent',
        { eventId: event.id, groupId, shareId, alertId, arrivingUserId: arrivedUserId },
      ),
      this.membership.eligible(groupId, userId),
      this.call<{ active?: boolean }>(
        this.identity,
        'ProfileService',
        'CheckAccountStatus',
        { userId },
      ),
    ]);

    return arrival.current === true && member && account.active === true;
  }

  /** Release the three connections. */
  close(): void {
    this.location.close();
    this.identity.close();
    this.membership.close();
  }
}
