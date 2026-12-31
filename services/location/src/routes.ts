import {
  policyRead,
  policyMatch,
  installSnapshotValidators,
} from '../../../packages/server/policy-http.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import cors from '@fastify/cors';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import {
  installMembers,
  memberFor,
  memberMode,
  requirePolicyAdmin,
} from '../../../packages/member-auth/requests.js';
import { queueGroupChange, producerEnabled } from '../../../packages/events/producer.js';
import { MemberError } from '../../../packages/member-auth/server.js';
import type { PolicyScope } from '../../../packages/member-auth/admin.js';
import { memberExport } from './export.js';
import { startErasure } from '../../../packages/member-auth/erasure.js';
import { eraseMember } from './erasure.js';
import { AccountStatusClient, CLASS_SHARE_SECONDS } from './classes.js';
import { checkLocationOwners } from './owner-checks.js';
import {
  isQualifyingArrival,
  locationArrivalEvent,
  type LocationArrivalEvent,
} from './arrival-alert.js';

type Member = {
  active: boolean;
  /** 2 is the owner; in a school class that is the teacher. */
  role: number;
  school?: boolean;
  parentAgreedLocation?: boolean;
  blocksOther?: boolean;
  blockedByOther?: boolean;
  groupFeaturesAvailable: boolean;
  region: string;
  organizationId: string;
};
type Scope = { type: string; id?: string };
type Policy = {
  enabled: boolean;
  maxShareSeconds: number;
  pinLifetimeSeconds: number;
};
type Edit = {
  scope: Scope;
  expectedVersion: string;
  values: Policy;
  reason: string;
};

/** An expected error whose message is safe to return. */
class Failure extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const scopeKey = (s: Scope) => (s.type === 'global' ? 'global' : s.type + ':' + s.id);

// Hide expired data on reads even if physical cleanup is delayed.
async function cleanup(db: pg.Pool | pg.PoolClient) {
  if (db instanceof pg.Pool) {
    const client = await db.connect();

    try {
      await client.query('BEGIN');
      await cleanup(client);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    return;
  }

  const affected = producerEnabled()
    ? (
        await db.query(
          `SELECT gid FROM location_shares WHERE NOT stopped AND ends<=clock_timestamp()
     UNION SELECT s.gid FROM location_points p JOIN location_shares s ON s.id=p.share WHERE p.expires<=clock_timestamp()
     UNION SELECT gid FROM location_pins WHERE expires<=clock_timestamp()`,
        )
      ).rows
    : [];

  await db.query(
    'UPDATE location_shares SET stopped=true WHERE NOT stopped AND ends<=clock_timestamp()',
  );

  await db.query(
    `UPDATE location_arrival_alerts a SET revoked_at=clock_timestamp()
     FROM location_shares s
     WHERE a.share_id=s.id AND a.revoked_at IS NULL
       AND (s.stopped OR s.ends<=clock_timestamp())`,
  );

  await db.query(
    'DELETE FROM location_points WHERE expires<=clock_timestamp() OR share IN (SELECT id FROM location_shares WHERE stopped)',
  );

  await db.query('DELETE FROM location_pins WHERE expires<=clock_timestamp()');
  for (const row of affected) await queueGroupChange(db, 'location', row.gid);
}

/** Add the location sharing, pin and admin limit routes. */
export function register(app: FastifyInstance) {
  installSnapshotValidators(app);
  const realMembers = memberMode();
  if (realMembers) installMembers(app);
  const url = process.env.LOCATION_DATABASE_URL;

  const pool = url
    ? new pg.Pool({ connectionString: url, connectionTimeoutMillis: 2000 })
    : undefined;

  app.addHook('onRequest', async (req, reply) => {
    if (req.routeOptions.url === '/readyz') {
      try {
        if (!pool) throw Error();

        const ready = await pool.query(
          "SELECT 1 FROM location_policy WHERE scope='global' AND to_regclass('location_shares') IS NOT NULL AND to_regclass('location_points') IS NOT NULL AND to_regclass('location_pins') IS NOT NULL AND to_regclass('location_event_outbox') IS NOT NULL AND to_regclass('location_arrival_alerts') IS NOT NULL",
        );

        if (!ready.rowCount || (!realMembers && process.env.CIRCLEUP_LOCAL !== '1')) throw Error();
        if (producerEnabled()) await pool.query('SELECT id FROM location_event_outbox LIMIT 0');
      } catch {
        return reply.code(503).send({ status: 'unavailable' });
      }
    }
  });

  app.addHook('onClose', async () => {
    await pool?.end();
  });

  // Production requires a configured public verifier; synthetic identities remain local only.
  if (!realMembers && (process.env.CIRCLEUP_LOCAL !== '1' || process.env.NODE_ENV === 'production'))
    return;

  app.register(cors, {
    origin: [
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      ...(process.env.MEMBER_WEB_ORIGIN ? [process.env.MEMBER_WEB_ORIGIN] : []),
    ],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    exposedHeaders: ['ETag'],
  });

  const schemas = JSON.parse(readFileSync('docs v2/openapi.json', 'utf8')).components.schemas;

  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.MembershipService'
  ] as grpc.ServiceDefinition;

  const Client = grpc.makeGenericClientConstructor(service, 'MembershipService');
  const port = Number(process.env.LOCATION_GROUPS_PORT || 9102);
  const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';
  const tlsDirectory = process.env.LOCATION_GROUPS_TLS_DIR;

  // The production Groups server requires mutual TLS; plaintext is only a local fixture option.
  const credentials =
    local && !tlsDirectory
      ? grpc.credentials.createInsecure()
      : (() => {
          const directory = tlsDirectory ?? '/run/tls';
          return grpc.credentials.createSsl(
            readFileSync(join(directory, 'ca.pem')),
            readFileSync(join(directory, 'key.pem')),
            readFileSync(join(directory, 'cert.pem')),
          );
        })();

  const client = new Client(
    process.env.LOCATION_GROUPS_TARGET ?? (local ? 'localhost:' + port : 'groups:9102'),
    credentials,
  );

  const timer = setInterval(() => {
    if (pool) void cleanup(pool).catch(() => app.log.warn('Location cleanup failed'));
  }, 15000);

  timer.unref();

  const accounts = new AccountStatusClient();

  app.addHook('onClose', async () => {
    clearInterval(timer);
    client.close();
    accounts.close();
  });

  // Registered after the pool's close hook, so it finishes before the pool closes.
  if (pool) startErasure(app, 'location', member => eraseMember(pool, member.userId));

  /** Ask Groups whether this person is a current member. */
  function membership(groupId: string, userId: string, otherUserId?: string) {
    return new Promise<Member>((resolve, reject) =>
      client.CheckMembership(
        { groupId, userId, ...(otherUserId ? { otherUserId } : {}) },
        { deadline: Date.now() + 1200 },
        (err: grpc.ServiceError | null, m: Member) => {
          if (err)
            return reject(
              err.code === grpc.status.NOT_FOUND ? new Failure(404, 'Unknown group') : err,
            );
          // Normalize once for both policy lookup and persisted share/pin owners.
          resolve({ ...m, organizationId: m.organizationId?.toLowerCase() });
        },
      ),
    );
  }

  const base = '/v1/groups/:groupId/location';
  const admin = '/v1/admin/policies/location';

  /** List earlier limits, or restore one as a new version. */
  async function policyHistory(
    request: FastifyRequest,
    reply: import('fastify').FastifyReply,
    restore: boolean,
  ) {
    let db: pg.PoolClient | undefined;

    try {
      if (!pool) throw Error();
      if (!realMembers && request.headers.authorization !== 'Bearer local-admin')
        throw new Failure(403, 'Access denied');
      const body = request.body as Edit & { version?: string };
      const query = request.query as { scopeType: string; scopeId?: string; before?: string };
      if (
        (!restore &&
          Object.keys(query).some(key => !['scopeType', 'scopeId', 'before'].includes(key))) ||
        (restore &&
          (!body?.scope || Object.keys(body.scope).some(key => !['type', 'id'].includes(key))))
      )
        throw new Failure(400, 'Invalid scope');
      const scope = restore ? body?.scope : { type: query.scopeType, id: query.scopeId };
      if (
        !scope ||
        !(
          (scope.type === 'global' && scope.id === undefined) ||
          (scope.type === 'region' && /^[A-Z]{2}$/.test(scope.id ?? '')) ||
          (scope.type === 'organization' && uuid.test(scope.id ?? ''))
        )
      )
        throw new Failure(400, 'Invalid scope');
      if (scope.type === 'organization') scope.id = scope.id?.toLowerCase();
      if (realMembers) requirePolicyAdmin(request, 'location', scope as PolicyScope);
      db = await pool.connect();
      await db.query('BEGIN');

      await db.query(
        'LOCK TABLE location_policy IN ' + (restore ? 'EXCLUSIVE' : 'SHARE') + ' MODE',
      );

      if (restore) {
        if (
          !/^v[1-9][0-9]{0,8}$/.test(body.version ?? '') ||
          typeof body.reason !== 'string' ||
          !body.reason.trim() ||
          body.reason.length > 400 ||
          !/^v[1-9][0-9]{0,8}$/.test(body.expectedVersion)
        )
          throw new Failure(400, 'Invalid rollback');

        const old = (
          await db.query(
            'SELECT after_values FROM location_policy_history WHERE scope=$1 AND version=$2',
            [scopeKey(scope), Number(body.version!.slice(1))],
          )
        ).rows[0];

        if (!old) throw new Failure(404, 'Unknown version');

        const result = await policy(db, request, {
          ...body,
          scope,
          values: old.after_values.values,
        });

        await db.query('COMMIT');
        return result;
      }

      if (query.before && !/^[1-9][0-9]{0,8}$/.test(query.before))
        throw new Failure(400, 'Invalid cursor');

      const rows = (
        await db.query(
          `SELECT id,version,actor AS "actorId",reason,before_values AS before,
        after_values AS after,created_at AS "createdAt" FROM location_policy_history
        WHERE scope=$1 AND ($2::integer IS NULL OR version<$2) ORDER BY version DESC LIMIT 101`,
          [scopeKey(scope), query.before ? Number(query.before) : null],
        )
      ).rows;

      await db.query('COMMIT');
      return {
        items: rows.slice(0, 100),
        ...(rows.length > 100 ? { nextCursor: String(rows[99].version) } : {}),
      };
    } catch (error) {
      if (db) await db.query('ROLLBACK');

      const status =
        error instanceof Failure
          ? error.code
          : error instanceof MemberError
            ? error.status
            : (error as { statusCode?: number }).statusCode === 412
              ? 412
              : 503;

      return reply.code(status).send({ status, title: 'Policy request failed' });
    } finally {
      db?.release();
    }
  }

  app.get(admin + '/history', (request, reply) => policyHistory(request, reply, false));
  app.post(admin + '/rollback', (request, reply) => policyHistory(request, reply, true));

  // Download everything Location stores about this signed-in member.
  app.get('/v1/location/export', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const auth = req.headers.authorization;
    const n = /^Bearer local-([1-4])$/.exec(auth ?? '')?.[1];

    const uid = realMembers
      ? (memberFor(req)?.userId ?? '')
      : n
        ? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', n)
        : '';

    try {
      if (!uid) throw new Failure(auth ? 403 : 401, 'Access denied');
      if (!pool) throw Error();

      return await memberExport(pool, uid);
    } catch (e) {
      const status =
        e instanceof Failure ? e.code : e instanceof MemberError ? e.status : 503;

      return reply
        .code(status)
        .type('application/problem+json')
        .send({
          status,
          title: e instanceof Failure ? e.message : 'Location unavailable',
        });
    }
  });

  const routes = [
    ['GET', base + '/availability'],
    ['POST', base + '/shares', 'ShareInput'],
    ['PUT', base + '/shares/:shareId/point', 'Point'],
    ['DELETE', base + '/shares/:shareId'],
    ['DELETE', base + '/shares/:shareId/arrival-alert'],
    ['GET', base],
    ['POST', base + '/pins', 'PinInput'],
    ['GET', admin],
    ['PUT', admin, 'LocationPolicyUpdate'],
  ] as const;

  for (const [method, path, model] of routes) {
    const policyRoute = path === admin;
    const availability = path === base + '/availability';

    const body =
      model === 'LocationPolicyUpdate'
        ? {
            ...schemas.LocationPolicyUpdate,
            properties: {
              ...schemas.LocationPolicyUpdate.properties,
              values: schemas.LocationPolicy,
              // Validate the discriminator explicitly below. Fastify strips fields
              // while trying oneOf branches and can otherwise discard a region ID.
              scope: {
                type: 'object',
                required: ['type'],
                properties: {
                  type: { type: 'string' },
                  id: { type: 'string' },
                },
                additionalProperties: false,
              },
            },
          }
        : model
          ? schemas[model]
          : undefined;

    app.route({
      method,
      url: path,
      schema: body ? { body } : {},

      /** Check the caller, then run the requested operation in one transaction. */
      async handler(req, reply) {
        reply.header('Cache-Control', 'no-store');
        const auth = req.headers.authorization;
        const n = /^Bearer local-([1-4])$/.exec(auth ?? '')?.[1];

        const uid = realMembers
          ? (memberFor(req)?.userId ?? '')
          : n
            ? 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replaceAll('x', n)
            : '';

        const { groupId: gid, shareId: sid } = req.params as Record<string, string>;
        let db: pg.PoolClient | undefined;

        try {
          if (policyRoute ? !realMembers && auth !== 'Bearer local-admin' : !uid)
            throw new Failure(auth ? 403 : 401, 'Access denied');
          if (!policyRoute && (!uuid.test(gid) || (sid && !uuid.test(sid))))
            throw new Failure(400, 'Invalid ID');
          if (!pool) throw Error();

          // An owner can always stop sending, including during a membership outage.
          const member =
            policyRoute || method === 'DELETE' ? undefined : await membership(gid, uid);

          db = await pool.connect();
          await db.query('BEGIN');

          // Serialize policy edits against starts and point writes. Row locks order stop vs update.
          await db.query(
            'LOCK TABLE location_policy IN ' +
              (policyRoute && method === 'PUT' ? 'EXCLUSIVE' : 'SHARE') +
              ' MODE',
          );

          let result: unknown;

          if (policyRoute) {
            result = await policy(db, req);

            if (method === 'GET') {
              const view = result as { version: string };
              const response = policyRead(req, reply, view);

              if (reply.sent) {
                await db.query('COMMIT');
                return response;
              }
            }
          } else if (method === 'DELETE') {
            if (path.endsWith('/arrival-alert')) {
              const share = await db.query(
                'SELECT 1 FROM location_shares WHERE gid=$1 AND id=$2 AND uid=$3',
                [gid, sid, uid],
              );

              if (!share.rowCount) throw new Failure(404, 'Unknown share');
              await db.query(
                'UPDATE location_arrival_alerts SET revoked_at=clock_timestamp() WHERE share_id=$1 AND revoked_at IS NULL',
                [sid],
              );
            } else {
              const stopped = await db.query(
                'UPDATE location_shares SET stopped=true WHERE gid=$1 AND id=$2 AND uid=$3',
                [gid, sid, uid],
              );

              if (!stopped.rowCount) throw new Failure(404, 'Unknown share');
              await db.query(
                'UPDATE location_arrival_alerts SET revoked_at=clock_timestamp() WHERE share_id=$1 AND revoked_at IS NULL',
                [sid],
              );
              await db.query('DELETE FROM location_points WHERE share=$1', [sid]);
              await queueGroupChange(db, 'location', gid);
            }
          } else if (member) {
            if (!member.active || (!member.groupFeaturesAvailable && !availability)) {
              await revoke(db, gid, uid);
              await db.query('COMMIT');
              throw new Failure(403, 'Membership required');
            }

            const settings = (
              await db.query(
                "SELECT settings FROM location_policy WHERE scope=ANY($1) ORDER BY CASE scope WHEN 'global' THEN 0 WHEN $2 THEN 1 ELSE 2 END",
                [
                  ['global', 'region:' + member.region, 'organization:' + member.organizationId],
                  'region:' + member.region,
                ],
              )
            ).rows;

            const config = Object.assign({}, ...settings.map(r => r.settings)) as Policy;

            // A disabled feature is a successful availability answer, not a failed operation.
            if (availability) {
              await db.query('COMMIT');

              return { enabled: member.groupFeaturesAvailable && config.enabled };
            }

            if (!config.enabled) throw new Failure(403, 'Sharing disabled');

            // In a class, a student under 18 needs a parent's yes before any position is accepted.
            if (
              member.school &&
              method !== 'GET' &&
              !(await accounts.mayShare(uid, member.parentAgreedLocation === true))
            ) {
              await revoke(db, gid, uid);
              await db.query('COMMIT');
              throw new Failure(403, 'Parent approval required');
            }

            if (method === 'GET') {
              const owners = (
                await db.query(
                  'SELECT uid FROM location_shares WHERE gid=$1 AND NOT stopped UNION SELECT uid FROM location_pins WHERE gid=$1',
                  [gid],
                )
              ).rows;

              const teachers = new Set<string>();
              const blocked = new Set<string>();

              const checked = await checkLocationOwners(owners.map(row => row.uid), async owner => {
                const m = await membership(gid, owner, uid);

                // A parent's withdrawal ends a running class share here.
                const allowed = m.active && m.groupFeaturesAvailable &&
                  (!m.school || (await accounts.mayShare(owner, m.parentAgreedLocation === true)));

                return {
                  allowed,
                  role: m.role,
                  // School classes keep today's rule so a student cannot hide from the teacher.
                  blocked: !member.school && (m.blocksOther === true || m.blockedByOther === true),
                };
              });

              // All checks must succeed before returning data; revocations remain in this transaction.
              for (const [owner, result] of checked) {
                if (!result.allowed) await revoke(db, gid, owner);
                else {
                  if (result.role === 2) teachers.add(owner);
                  if (result.blocked) blocked.add(owner);
                }
              }

              // Classmates never see each other. The owner must still be a teacher today.
              const seesAll = !member.school ||
                (member.role === 2 && (await accounts.status(uid)).teacher === true);
              const visible = (row: { userId: string }) =>
                checked.has(row.userId) &&
                !blocked.has(row.userId) &&
                (seesAll || row.userId === uid || teachers.has(row.userId));

              const shares = await db.query(
                `SELECT s.id,s.uid AS "userId",s.ends AS "endsAt",
                        p.point AS "latestPoint",p.expires AS "latestPointExpiresAt",
                        CASE WHEN s.uid=$2 AND a.share_id IS NOT NULL AND a.revoked_at IS NULL
                          THEN jsonb_build_object('pinId',a.pin_id,'label',a.destination_label)
                          ELSE NULL END AS "arrivalAlert"
                 FROM location_shares s
                 LEFT JOIN location_points p ON p.share=s.id AND p.expires>clock_timestamp()
                 LEFT JOIN location_arrival_alerts a ON a.share_id=s.id
                 WHERE s.gid=$1 AND NOT s.stopped AND s.ends>clock_timestamp()`,
                [gid, uid],
              );

              const pins = await db.query(
                'SELECT id,uid AS "userId",position,expires AS "expiresAt" FROM location_pins WHERE gid=$1 AND expires>clock_timestamp()',
                [gid],
              );

              result = {
                ...(member.school ? { school: true } : {}),
                shares: shares.rows
                  .filter(visible)
                  .map(r => ({
                    ...r,
                    latestPoint: r.latestPoint ?? undefined,
                    latestPointExpiresAt: r.latestPointExpiresAt ?? undefined,
                    arrivalAlert: r.arrivalAlert ?? undefined,
                  })),
                pins: pins.rows.filter(visible),
              };
            } else if (method === 'PUT') {
              const { sequence } = req.body as { sequence: number };
              if (!Number.isSafeInteger(sequence)) throw new Failure(400, 'Invalid sequence');

              const row = (
                await db.query(
                  'SELECT seq,stopped,ends FROM location_shares WHERE gid=$1 AND id=$2 AND uid=$3 FOR UPDATE',
                  [gid, sid, uid],
                )
              ).rows[0];

              if (!row) throw new Failure(404, 'Unknown share');
              if (
                row.stopped ||
                !(
                  await db.query(
                    'SELECT 1 FROM location_shares WHERE id=$1 AND ends>clock_timestamp()',
                    [sid],
                  )
                ).rowCount
              )
                throw new Failure(409, 'Share ended');

              if (sequence > Number(row.seq)) {
                await db.query('UPDATE location_shares SET seq=$2 WHERE id=$1', [sid, sequence]);

                await db.query(
                  "INSERT INTO location_points VALUES($1,$2,least($3::timestamptz,clock_timestamp()+interval '60 seconds')) ON CONFLICT(share) DO UPDATE SET point=excluded.point,expires=excluded.expires",
                  [sid, req.body, row.ends],
                );

                const point = req.body as {
                  latitude: number;
                  longitude: number;
                  capturedAt: string;
                  accuracyMeters?: number;
                };
                const alert = (
                  await db.query<{
                    groupId: string;
                    ownerId: string;
                    destination: { latitude: number; longitude: number };
                  }>(
                    `SELECT group_id AS "groupId",owner_id AS "ownerId",destination
                     FROM location_arrival_alerts
                     WHERE share_id=$1 AND reached_at IS NULL AND revoked_at IS NULL
                     FOR UPDATE`,
                    [sid],
                  )
                ).rows[0];

                if (
                  alert &&
                  isQualifyingArrival(point, alert.destination, Date.now())
                ) {
                  const eventId = randomUUID();
                  const event = locationArrivalEvent({
                    id: eventId,
                    type: 'location.arrival',
                    version: 1,
                    source: 'location',
                    occurredAt: new Date().toISOString(),
                    subject: eventId,
                    requestId: randomUUID(),
                    data: {
                      groupId: gid,
                      shareId: sid,
                      alertId: eventId,
                      arrivedUserId: alert.ownerId,
                    },
                  }) satisfies LocationArrivalEvent;

                  const claimed = await db.query(
                    `UPDATE location_arrival_alerts
                     SET reached_at=clock_timestamp(),event_id=$2
                     WHERE share_id=$1 AND reached_at IS NULL AND revoked_at IS NULL`,
                    [sid, eventId],
                  );

                  if (claimed.rowCount) {
                    await db.query(
                      'INSERT INTO location_event_outbox(id,payload) VALUES($1,$2)',
                      [event.id, event],
                    );
                  }
                }

                await queueGroupChange(db, 'location', gid);
              }
            } else {
              const pin = model === 'PinInput';
              const args = [gid, uid, member.region, member.organizationId];

              result = await repeat(db, req, uid, path, async () => {
                if (pin) {
                  const result = (
                    await db!.query(
                      `INSERT INTO location_pins(gid,uid,region,org,position,expires) VALUES($1,$2,$3,$4,$5,clock_timestamp()+$6*interval '1 second') RETURNING id,uid AS "userId",expires AS "expiresAt"`,
                      [...args, req.body, config.pinLifetimeSeconds],
                    )
                  ).rows[0];

                  await queueGroupChange(db!, 'location', gid);
                  return result;
                }

                const duration = (req.body as { durationSeconds: number }).durationSeconds;
                if (
                  duration > config.maxShareSeconds ||
                  (member.school && duration > CLASS_SHARE_SECONDS)
                )
                  throw new Failure(400, 'Duration exceeds policy');

                await db!.query(
                  'UPDATE location_shares SET stopped=true WHERE gid=$1 AND uid=$2 AND ends<=clock_timestamp() AND NOT stopped',
                  [gid, uid],
                );

                await db!.query(
                  `UPDATE location_arrival_alerts a SET revoked_at=clock_timestamp()
                   FROM location_shares s
                   WHERE a.share_id=s.id AND s.gid=$1 AND s.uid=$2
                     AND s.stopped AND a.revoked_at IS NULL`,
                  [gid, uid],
                );

                const share = (
                  await db!.query(
                    `INSERT INTO location_shares(gid,uid,region,org,ends) VALUES($1,$2,$3,$4,clock_timestamp()+$5*interval '1 second') RETURNING id,uid AS "userId",ends AS "endsAt"`,
                    [...args, duration],
                  )
                ).rows[0];

                const arrivalAlert = (req.body as {
                  arrivalAlert?: { pinId: string; consent: true };
                }).arrivalAlert;

                // An alert would tell the whole class where a student is.
                if (arrivalAlert && member.school)
                  throw new Failure(400, 'Arrival alerts are not available in classes');

                if (arrivalAlert) {
                  const pin = (
                    await db!.query<{
                      ownerId: string;
                      position: { latitude: number; longitude: number; label?: string };
                    }>(
                      `SELECT uid AS "ownerId",position FROM location_pins
                       WHERE id=$1 AND gid=$2 AND expires>clock_timestamp()
                       FOR SHARE`,
                      [arrivalAlert.pinId, gid],
                    )
                  ).rows[0];

                  if (!pin) throw new Failure(404, 'Current group pin required');
                  const pinOwner = await membership(gid, pin.ownerId, uid);

                  if (!pinOwner.active || !pinOwner.groupFeaturesAvailable) {
                    await revoke(db!, gid, pin.ownerId);
                    throw new Failure(404, 'Current group pin required');
                  }

                  // Hide blocks without stopping the owner's active share for everyone else.
                  if (pinOwner.blocksOther || pinOwner.blockedByOther) {
                    throw new Failure(404, 'Current group pin required');
                  }

                  const position = pin.position;
                  await db!.query(
                    `INSERT INTO location_arrival_alerts(
                       share_id,group_id,owner_id,pin_id,destination,destination_label
                     ) VALUES($1,$2,$3,$4,$5,$6)`,
                    [
                      share.id,
                      gid,
                      uid,
                      arrivalAlert.pinId,
                      { latitude: position.latitude, longitude: position.longitude },
                      position.label ?? 'Saved pin',
                    ],
                  );
                }

                await queueGroupChange(db!, 'location', gid);
                return share;
              });

              if (pin) result = { ...(result as object), position: req.body };
            }
          }

          await db.query('COMMIT');
          return reply.code(method === 'POST' ? 201 : result ? 200 : 204).send(result);
        } catch (e) {
          await db?.query('ROLLBACK').catch(() => {});

          const status =
            e instanceof Failure
              ? e.code
              : e instanceof MemberError
                ? e.status
                : (e as { statusCode?: number }).statusCode === 412
                  ? 412
                  : (e as { code?: string }).code === '23505'
                    ? 409
                    : 503;

          return reply
            .code(status)
            .type('application/problem+json')
            .send({
              status,
              title:
                e instanceof Failure
                  ? e.message
                  : status === 409
                    ? 'Already sharing'
                    : 'Location unavailable',
            });
        } finally {
          db?.release();
        }
      },
    });
  }
}

/** Remove a member's shares, positions and pins when they lose access. */
async function revoke(db: pg.PoolClient, gid: string, uid: string) {
  await db.query(
    'WITH revoked AS (UPDATE location_shares SET stopped=true WHERE gid=$1 AND uid=$2 AND NOT stopped RETURNING id) DELETE FROM location_points WHERE share IN (SELECT id FROM revoked)',
    [gid, uid],
  );

  await db.query(
    `UPDATE location_arrival_alerts a SET revoked_at=clock_timestamp()
     FROM location_shares s
     WHERE a.share_id=s.id AND s.gid=$1 AND s.uid=$2 AND a.revoked_at IS NULL`,
    [gid, uid],
  );

  await db.query('DELETE FROM location_pins WHERE gid=$1 AND uid=$2', [gid, uid]);
}

// Lock the retry key before checking it so two simultaneous requests agree.
async function repeat(
  db: pg.PoolClient,
  req: FastifyRequest,
  actor: string,
  op: string,
  run: () => Promise<object>,
) {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 16 || key.length > 512)
    throw new Failure(400, 'Invalid retry key');
  const args = [actor, op, key];
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [JSON.stringify(args)]);

  const fingerprint = createHash('sha256')
    .update(JSON.stringify([req.params, req.body]))
    .digest('hex');

  const prior = (
    await db.query(
      'SELECT fingerprint,result FROM location_requests WHERE actor=$1 AND operation=$2 AND key=$3',
      args,
    )
  ).rows[0];

  if (prior) {
    if (prior.fingerprint !== fingerprint) throw new Failure(409, 'Retry payload changed');
    return prior.result;
  }

  const result = await run();

  await db.query('INSERT INTO location_requests VALUES($1,$2,$3,$4,$5)', [
    ...args,
    fingerprint,
    result,
  ]);

  return result;
}

// Scope authorization precedes reads and writes; absent overrides inherit the global version.
async function policy(db: pg.PoolClient, req: FastifyRequest, override?: Edit) {
  const edit = override ?? (req.body as Edit);
  const q = req.query as { scopeType: string; scopeId?: string };
  const scope = edit?.scope ?? { type: q.scopeType, id: q.scopeId };
  if (
    (edit && Object.keys(scope).some(key => !['type', 'id'].includes(key))) ||
    (!edit && Object.keys(q).some(key => !['scopeType', 'scopeId'].includes(key)))
  )
    throw new Failure(400, 'Invalid scope');
  if (
    !(
      (scope.type === 'global' && scope.id === undefined) ||
      (scope.type === 'region' && /^[A-Z]{2}$/.test(scope.id ?? '')) ||
      (scope.type === 'organization' && uuid.test(scope.id ?? ''))
    )
  )
    throw new Failure(400, 'Invalid scope');
  // PostgreSQL compares scope keys as text. Normalize GET and PUT before
  // key construction, retry fingerprinting, audit and outbox writes.
  if (scope.type === 'organization') scope.id = scope.id?.toLowerCase();

  const actor = memberMode()
    ? requirePolicyAdmin(req, 'location', scope as PolicyScope).userId
    : 'local-admin';

  const key = scopeKey(scope);

  const row = (await db.query('SELECT settings,version FROM location_policy WHERE scope=$1', [key]))
    .rows[0];

  const inherited =
    row ??
    (await db.query("SELECT version,settings FROM location_policy WHERE scope='global'")).rows[0];

  const version = inherited.version;

  if (req.method === 'GET') {
    return { scope, version: 'v' + version, values: inherited.settings };
  }

  return repeat(db, req, actor, 'policy', async () => {
    const affected = producerEnabled()
      ? (
          await db.query(
            `SELECT gid FROM location_shares WHERE $1='global' OR ($1='region' AND region=$2)
       OR ($1='organization' AND lower(org)=$2)
       UNION SELECT gid FROM location_pins WHERE $1='global' OR ($1='region' AND region=$2)
       OR ($1='organization' AND lower(org)=$2)`,
            [scope.type, scope.id ?? null],
          )
        ).rows
      : [];

    const { values, reason } = edit;
    const conditional = policyMatch(req, edit.expectedVersion);
    if (edit.expectedVersion !== 'v' + version)
      throw new Failure(conditional ? 412 : 409, 'Stale policy');
    if (
      !reason.trim() ||
      values.maxShareSeconds < 60 ||
      values.maxShareSeconds > 28800 ||
      !Number.isSafeInteger(values.pinLifetimeSeconds) ||
      values.pinLifetimeSeconds > 2147483647
    )
      throw new Failure(400, 'Invalid policy');

    const revision = Number(
      (await db.query("SELECT nextval('location_policy_revision_seq') AS revision")).rows[0]
        .revision,
    );

    const args = [key, revision, values];

    await db.query(
      'INSERT INTO location_policy VALUES($1,$2,$3) ON CONFLICT(scope) DO UPDATE SET settings=excluded.settings,version=excluded.version',
      args,
    );

    await db.query(
      'INSERT INTO location_audit(scope,version,settings,reason,actor) VALUES($1,$2,$3,$4,$5)',
      [...args, reason, actor],
    );

    const view = { scope, version: 'v' + revision, values };
    const previous = { scope, version: 'v' + version, values: inherited.settings };

    await db.query(
      'INSERT INTO location_policy_history(scope,version,actor,reason,before_values,after_values) VALUES($1,$2,$3,$4,$5,$6)',
      [
        key,
        revision,
        actor === 'local-admin' ? '11111111-1111-4111-8111-111111111111' : actor,
        reason,
        previous,
        view,
      ],
    );

    const policyId = (
      await db.query(
        'INSERT INTO location_policy_ids(scope) VALUES($1) ON CONFLICT(scope) DO UPDATE SET scope=EXCLUDED.scope RETURNING id',
        [key],
      )
    ).rows[0].id;

    if (producerEnabled()) {
      const id = randomUUID();

      await db.query('INSERT INTO location_event_outbox(id,payload) VALUES($1,$2)', [
        id,
        {
          id,
          type: 'policy.changed',
          version: 1,
          source: 'location',
          occurredAt: new Date().toISOString(),
          subject: policyId,
          requestId: req.id,
          data: { policyId, revision, scope },
        },
      ]);
    }

    await db.query('INSERT INTO location_outbox(payload) VALUES($1)', [view]);

    // Re-evaluate effective settings so narrower overrides survive broader changes.
    for (const table of ['location_shares', 'location_pins']) {
      const action =
        table === 'location_shares'
          ? 'UPDATE location_shares SET stopped=true'
          : 'DELETE FROM location_pins';

      await db.query(
        action +
          ` WHERE ($1='global' OR ($1='region' AND region=$2) OR ($1='organization' AND lower(org)=$2))
AND NOT (SELECT (settings->>'enabled')::boolean FROM location_policy
WHERE scope IN ('global','region:'||region,'organization:'||lower(org))
ORDER BY CASE WHEN scope='global' THEN 0 WHEN scope LIKE 'region:%' THEN 1 ELSE 2 END DESC LIMIT 1)`,
        [scope.type, scope.id ?? null],
      );
    }

    await cleanup(db);
    for (const row of affected) await queueGroupChange(db, 'location', row.gid);
    return view;
  });
}
