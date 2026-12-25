import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { locationArrivalEvent, type LocationArrivalEvent } from '../../../packages/events/contract.js';
import { getPool } from './db.js';

type EligiblePage = { userIds: string[]; nextPageToken: string };
type EligibleRequest = { groupId: string; pageSize: number; pageToken: string };

const membershipService = loadSync('docs v2/internal.proto')[
  'circleup.internal.v1.MembershipService'
] as grpc.ServiceDefinition;
const memberListMethod = membershipService.ListEligibleGroupMembers as grpc.MethodDefinition<
  EligibleRequest,
  EligiblePage
>;

/** Read the current active, group-policy-eligible members through Groups' paginated RPC. */
export async function listEligibleGroupMembers(groupId: string): Promise<string[]> {
  const directory = process.env.NOTIFICATIONS_GROUPS_TLS_DIR ?? '/run/tls';
  const client = new grpc.Client(
    process.env.NOTIFICATIONS_GROUPS_TARGET ?? 'groups:9102',
    grpc.credentials.createSsl(
      readFileSync(join(directory, 'ca.pem')),
      readFileSync(join(directory, 'key.pem')),
      readFileSync(join(directory, 'cert.pem')),
    ),
  );
  const userIds: string[] = [];
  let pageToken = '';

  try {
    do {
      const page = await new Promise<EligiblePage>((resolve, reject) => {
        client.makeUnaryRequest(
          memberListMethod.path,
          memberListMethod.requestSerialize,
          memberListMethod.responseDeserialize,
          { groupId, pageSize: 200, pageToken },
          { deadline: Date.now() + 1200 },
          (error, value) => {
            if (error) reject(error);
            else resolve(value as EligiblePage);
          },
        );
      });

      userIds.push(...page.userIds);
      pageToken = page.nextPageToken;
    } while (pageToken);

    return userIds;
  } finally {
    client.close();
  }
}

export type ArrivalFanoutAdapters = {
  listEligibleGroupMembers(groupId: string): Promise<string[]>;
  /** Must check the live event/share and a user's current membership and account status. */
  isCurrent(event: LocationArrivalEvent, recipientId: string): Promise<boolean>;
  isMuted(groupId: string, recipientId: string): Promise<boolean>;
  insertInbox(recipientId: string, event: LocationArrivalEvent): Promise<boolean>;
};

/** Local/testable fanout boundary; no production consumer calls this yet. */
export async function fanoutArrivalEvent(
  value: unknown,
  adapters: ArrivalFanoutAdapters,
): Promise<number> {
  const event = locationArrivalEvent(value);
  const candidates = await adapters.listEligibleGroupMembers(event.data.groupId);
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
