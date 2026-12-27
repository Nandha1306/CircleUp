import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { locationArrivalEvent, type LocationArrivalEvent } from '../../../packages/events/contract.js';
import { getPool } from './db.js';

type EligiblePage = { userIds: string[]; nextPageToken: string };
type EligibleRequest = { groupId: string; pageSize: number; pageToken: string; causedBy: string };

const RPC_DEADLINE_MS = 1200;
const TOTAL_DEADLINE_MS = 15000;
const RETRY_BACKOFF_MS = [50, 100];

const membershipService = loadSync('docs v2/internal.proto')[
  'circleup.internal.v1.MembershipService'
] as grpc.ServiceDefinition;
const memberListMethod = membershipService.ListEligibleGroupMembers as grpc.MethodDefinition<
  EligibleRequest,
  EligiblePage
>;

function isEligiblePage(value: unknown): value is EligiblePage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'userIds' in value &&
    Array.isArray(value.userIds) &&
    value.userIds.every(userId => typeof userId === 'string') &&
    'nextPageToken' in value &&
    typeof value.nextPageToken === 'string'
  );
}

function isRetryableRpcError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === grpc.status.UNAVAILABLE || error.code === grpc.status.DEADLINE_EXCEEDED)
  );
}

function totalDeadlineError(): Error {
  return new Error(`Eligible member list exceeded its ${TOTAL_DEADLINE_MS}ms total deadline`);
}

function requestEligiblePage(
  client: grpc.Client,
  request: EligibleRequest,
  totalDeadline: number,
): Promise<unknown> {
  const deadline = Math.min(Date.now() + RPC_DEADLINE_MS, totalDeadline);
  const timeoutMs = deadline - Date.now();
  if (timeoutMs <= 0) return Promise.reject(totalDeadlineError());

  return new Promise((resolve, reject) => {
    let call: grpc.ClientUnaryCall | undefined;
    const timeout = setTimeout(() => {
      call?.cancel();
      if (Date.now() >= totalDeadline) reject(totalDeadlineError());
      else {
        const error = new Error('Groups member-list RPC exceeded its deadline') as Error & {
          code: number;
        };
        error.code = grpc.status.DEADLINE_EXCEEDED;
        reject(error);
      }
    }, timeoutMs);

    try {
      call = client.makeUnaryRequest(
        memberListMethod.path,
        memberListMethod.requestSerialize,
        memberListMethod.responseDeserialize,
        request,
        { deadline: new Date(deadline) },
        (error, value) => {
          clearTimeout(timeout);
          if (Date.now() >= totalDeadline) reject(totalDeadlineError());
          else if (error) reject(error);
          else resolve(value);
        },
      );
    } catch (error) {
      clearTimeout(timeout);
      reject(error);
    }
  });
}

/** Read the current active, group-policy-eligible members through Groups' paginated RPC. */
export async function listEligibleGroupMembers(groupId: string, causedBy = ''): Promise<string[]> {
  // The shared deadline bounds all pages, retries, and backoff for this lookup.
  const totalDeadline = Date.now() + TOTAL_DEADLINE_MS;
  const directory = process.env.NOTIFICATIONS_GROUPS_TLS_DIR ?? '/run/tls';
  const client = new grpc.Client(
    process.env.NOTIFICATIONS_GROUPS_TARGET ?? 'groups:9102',
    grpc.credentials.createSsl(
      readFileSync(join(directory, 'ca.pem')),
      readFileSync(join(directory, 'key.pem')),
      readFileSync(join(directory, 'cert.pem')),
    ),
  );
  const userIds = new Set<string>();
  const requestedTokens = new Set<string>();
  let pageToken = '';

  try {
    while (true) {
      if (requestedTokens.has(pageToken)) throw new Error('Groups repeated a member-list page token');
      requestedTokens.add(pageToken);

      let page: unknown;
      let attempt = 0;
      while (true) {
        if (Date.now() >= totalDeadline) throw totalDeadlineError();

        try {
          page = await requestEligiblePage(
            client,
            { groupId, pageSize: 200, pageToken, causedBy },
            totalDeadline,
          );
          break;
        } catch (error) {
          if (!isRetryableRpcError(error) || Date.now() >= totalDeadline) throw error;

          attempt++;
          if (attempt >= 3) throw error;

          const backoffMs = Math.min(
            RETRY_BACKOFF_MS[attempt - 1],
            totalDeadline - Date.now(),
          );
          await new Promise(resolve => setTimeout(resolve, backoffMs));
        }
      }

      if (!isEligiblePage(page)) throw new Error('Groups returned an invalid member-list page');
      for (const userId of page.userIds) userIds.add(userId);

      if (page.nextPageToken && requestedTokens.has(page.nextPageToken)) {
        throw new Error('Groups repeated a member-list page token');
      }
      pageToken = page.nextPageToken;

      if (!pageToken) {
        if (Date.now() >= totalDeadline) throw totalDeadlineError();
        return [...userIds];
      }
    }
  } finally {
    client.close();
  }
}

export type ArrivalFanoutAdapters = {
  listEligibleGroupMembers(groupId: string, causedBy: string): Promise<string[]>;
  /** Must check the live event/share and a user's current membership and account status. */
  isCurrent(event: LocationArrivalEvent, recipientId: string): Promise<boolean>;
  isMuted(groupId: string, recipientId: string): Promise<boolean>;
  insertInbox(recipientId: string, event: LocationArrivalEvent): Promise<boolean>;
};

/** Store one inbox row for each other current member; called by the arrival consumer. */
export async function fanoutArrivalEvent(
  value: unknown,
  adapters: ArrivalFanoutAdapters,
): Promise<number> {
  const event = locationArrivalEvent(value);
  const candidates = await adapters.listEligibleGroupMembers(
    event.data.groupId,
    event.data.arrivedUserId,
  );
  const recipients = new Set(candidates);
  if (!recipients.has(event.data.arrivedUserId)) return 0;
  if (!(await adapters.isCurrent(event, event.data.arrivedUserId))) return 0;

  recipients.delete(event.data.arrivedUserId);
  let inserted = 0;

  for (const recipientId of recipients) {
    if (!(await adapters.isCurrent(event, recipientId))) continue;
    if (await adapters.isMuted(event.data.groupId, recipientId)) continue;

    const recipientIsCurrent = await adapters.isCurrent(event, recipientId);
    const arrivingMemberIsCurrent = await adapters.isCurrent(event, event.data.arrivedUserId);
    if (!recipientIsCurrent || !arrivingMemberIsCurrent) continue;

    if (await adapters.insertInbox(recipientId, event)) inserted++;
  }

  return inserted;
}

/** Insert only an inbox row; the unique event/recipient key makes redelivery harmless. */
export async function insertArrivalInboxNotification(
  recipientId: string,
  event: LocationArrivalEvent,
): Promise<boolean> {
  const result = await getPool().query(
    `INSERT INTO notifications(event_id,user_id,kind,title,group_id)
     SELECT $1,$2,'location_arrival','A group member arrived at a saved place',$3
     WHERE NOT EXISTS (
       SELECT 1 FROM notification_preferences
       WHERE user_id=$2 AND $3=ANY(muted_group_ids)
     )
     ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING`,
    [event.id, recipientId, event.data.groupId],
  );

  return (result.rowCount ?? 0) > 0;
}
