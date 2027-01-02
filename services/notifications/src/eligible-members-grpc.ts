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

type Page = { user_ids: string[]; next_page_token: string };
type MemberListClient = Client & {
  listEligibleGroupMembers(
    input: { group_id: string; page_size: number; page_token: string; include_forming: boolean; caused_by: string },
    options: { deadline: Date },
    callback: (error: ServiceError | null, result?: Page) => void,
  ): unknown;
  checkMembership(
    input: { group_id: string; user_id: string },
    options: { deadline: Date },
    callback: (error: ServiceError | null, result?: { active?: boolean; role?: string | number }) => void,
  ): unknown;
  getInviteRecipient(
    input: { invite_id: string },
    options: { deadline: Date },
    callback: (error: ServiceError | null, result?: { recipient?: string }) => void,
  ): unknown;
};

/** mTLS client for Groups' explicitly allowlisted notification workload. */
export class EligibleMembersGrpc {
  private readonly client: MemberListClient;

  constructor(options: { address: string; caPath: string; certPath: string; keyPath: string; protoPath?: string }) {
    if (!/^[a-zA-Z0-9.-]+:\d+$/.test(options.address)) throw Error('Invalid Groups address');
    const definition = loadSync(options.protoPath ?? 'docs v2/internal.proto', {
      keepCase: true, longs: String, enums: String, defaults: true, oneofs: true,
    });
    const rpc = loadPackageDefinition(definition) as unknown as {
      circleup: { internal: { v1: { MembershipService: ServiceClientConstructor } } };
    };
    this.client = new rpc.circleup.internal.v1.MembershipService(
      options.address,
      credentials.createSsl(readFileSync(options.caPath), readFileSync(options.keyPath), readFileSync(options.certPath)),
      { 'grpc.max_receive_message_length': 64 * 1024, 'grpc.max_send_message_length': 64 * 1024 },
    ) as unknown as MemberListClient;
  }

  async ready() {
    await new Promise<void>((resolve, reject) => this.client.waitForReady(new Date(Date.now() + 2000), error =>
      error ? reject(Error('Groups member list unavailable')) : resolve()));
  }

  /** Fetch every page, without members who blocked the person behind the notification. */
  async currentMembers(groupId: string, causedBy = '', includeForming = true): Promise<string[]> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(groupId))
      throw Error('Invalid group ID');
    const ids = new Set<string>();
    const tokens = new Set<string>();
    let pageToken = '';
    const deadline = Date.now() + 10_000;
    for (let pageNumber = 0; pageNumber < 1000; pageNumber++) {
      if (Date.now() >= deadline) throw Error('Groups member list timed out');
      const page = await new Promise<Page>((resolve, reject) => this.client.listEligibleGroupMembers(
        { group_id: groupId, page_size: 200, page_token: pageToken, include_forming: includeForming, caused_by: causedBy },
        { deadline: new Date(deadline) },
        (error, response) => error || !response
          ? reject(Error('Groups member list unavailable'))
          : resolve(response),
      ));
      if (!Array.isArray(page.user_ids) || typeof page.next_page_token !== 'string' || page.user_ids.length > 200)
        throw Error('Invalid Groups member page');
      for (const id of page.user_ids) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))
          throw Error('Invalid Groups member page');
        ids.add(id.toLowerCase());
      }
      if (!page.next_page_token) return [...ids];
      if (page.next_page_token.length > 256) throw Error('Invalid Groups member cursor');
      if (page.next_page_token === pageToken || tokens.has(page.next_page_token))
        throw Error('Groups member cursor loop');
      tokens.add(page.next_page_token);
      pageToken = page.next_page_token;
    }
    throw Error('Groups member page limit exceeded');
  }

  /** Confirm that an event's owner ID is still the active owner before inbox delivery. */
  async isOwner(groupId: string, userId: string): Promise<boolean> {
    if (!uuidPattern.test(groupId) || !uuidPattern.test(userId)) throw Error('Invalid owner context');

    const result = await new Promise<{ active?: boolean; role?: string | number }>((resolve, reject) => {
      this.client.checkMembership(
        { group_id: groupId, user_id: userId },
        { deadline: new Date(Date.now() + 1200) },
        (error, response) => error || !response
          ? reject(Error('Owner lookup unavailable'))
          : resolve(response),
      );
    });

    return result.active === true && (result.role === 'ROLE_OWNER' || result.role === 2);
  }

  /** Read the invite address privately; delivery setting is intentionally not consulted. */
  async inviteRecipient(inviteId: string): Promise<string | undefined> {
    if (!uuidPattern.test(inviteId)) throw Error('Invalid invite ID');

    return new Promise<string | undefined>((resolve, reject) => {
      this.client.getInviteRecipient(
        { invite_id: inviteId },
        { deadline: new Date(Date.now() + 1200) },
        (error, response) => {
          if (error?.code === 5) return resolve(undefined);
          if (error || !response) return reject(Error('Invite lookup unavailable'));
          if (!response.recipient) return resolve(undefined);
          resolve(response.recipient);
        },
      );
    });
  }

  close() { this.client.close(); }
}
