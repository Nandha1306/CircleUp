import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { createService } from '../packages/server/index.js';
import { createMediaPool } from '../services/media/src/database.js';
import { ReservationStore } from '../services/media/src/reservations.js';
import { PolicyStore } from '../services/media/src/policies.js';
import { UploadStore } from '../services/media/src/uploads.js';
import { AlbumStore } from '../services/media/src/albums.js';
import { FilePrivateObjects } from '../services/media/src/objects.js';
import { ImageWorker } from '../services/media/src/image-worker.js';
import { register } from '../services/media/src/routes.js';
import { MediaError } from '../services/media/src/errors.js';

// Separate loopback-only fixture entrypoint. Never included in the production
// image. Identity/Groups decisions are synthetic; storage/SQL/decoder are real.
async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Local demo only');
  process.env.CIRCLEUP_LOCAL = '1';

  const pool = createMediaPool(),
    user = randomUUID(),
    group = randomUUID(),
    organizationId = randomUUID(),
    token = randomUUID();

  pool.on('error', () => console.error('Local demo database unavailable'));

  const context = { region: 'IN', organizationId },
    policies = new PolicyStore(pool),
    store = new ReservationStore(pool);

  const objects = new FilePrivateObjects(resolve('.tmp/media-album-demo', group)),
    uploads = new UploadStore(pool, objects),
    albums = new AlbumStore(pool, objects),
    worker = new ImageWorker(pool, objects);

  let signedIn = false,
    member = true,
    stopping = false;

  /** Accept only the demo's own token while it is signed in. */
  const authenticate = async (header?: string) => {
    if (!signedIn || header !== `Bearer ${token}`)
      throw new MediaError(401, 'UNAUTHENTICATED', 'Local sign-in required');
    return user;
  };

  const app = createService('media', app =>
    register(app, {
      store,
      policies,
      uploads,
      albums,
      access: {
        authenticate,
        membership: async () => ({
          active: member,
          groupFeaturesAvailable: true,
          role: 'member',
          ...context,
        }),
        authorizeAdmin: async () => {
          throw new MediaError(403, 'ADMIN_REQUIRED', 'No local administrator');
        },
      },
    }),
  );

  app.post('/v1/auth/otp/request', async (_request, reply) =>
    reply.code(202).send({ accepted: true }),
  );

  app.post('/v1/auth/otp/verify', async (request, reply) => {
    if ((request.body as { code?: string })?.code !== '111222')
      return reply.code(401).send({ code: 'INVALID_CODE' });
    signedIn = true;
    return { accessToken: token, tokenType: 'Bearer', expiresIn: 3600 };
  });

  app.delete('/v1/auth/session', async (request, reply) => {
    await authenticate(request.headers.authorization);
    signedIn = false;
    return reply.code(204).send();
  });

  app.get('/v1/groups', async request => {
    await authenticate(request.headers.authorization);
    return {
      items: member
        ? [
            {
              id: group,
              name: 'Weekend crew',
              currency: 'INR',
              status: 'active',
              ownerId: user,
              memberCount: 6,
            },
          ]
        : [],
    };
  });

  app.post('/__demo/remove', async request => {
    await authenticate(request.headers.authorization);
    member = false;
    return { removed: true };
  });

  await worker.ready();

  await policies.update(
    user,
    randomUUID(),
    {
      scope: { type: 'organization', id: organizationId },
      expectedVersion: 'v0',
      values: { enabled: true, imageMaxBytes: 12 * 1024 * 1024, groupStorageMaxBytes: 100_000_000 },
      reason: 'Isolated album demonstration',
    },
    'album-demo',
  );

  for (const [caption, sky, hill] of [
    ['A quiet morning by the coast', '#d9e8d9', '#416e61'],
    ['The long way home', '#e7d6b8', '#a7693c'],
    ['One more evening together', '#cddbdc', '#546777'],
  ]) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420"><rect width="640" height="420" fill="${sky}"/><circle cx="480" cy="100" r="45" fill="#fff4d4"/><path d="M0 280 Q160 80 350 280 T700 240 V420 H0Z" fill="${hill}"/><path d="M0 360 Q250 210 640 320 V420 H0Z" fill="#234b3a"/></svg>`;
    const bytes = await sharp(Buffer.from(svg)).jpeg().toBuffer();

    const grant = await store.reserve(
      user,
      group,
      randomUUID(),
      { bytes: bytes.length, contentType: 'image/jpeg', caption },
      context,
    );

    await uploads.upload(
      user,
      group,
      grant.photoId,
      grant.uploadToken,
      'image/jpeg',
      bytes,
      context,
    );

    await uploads.complete(user, group, grant.photoId, randomUUID(), context, 'album-demo');

    await worker.process({
      id: randomUUID(),
      requestId: 'album-demo',
      data: { groupId: group, photoId: grant.photoId },
    });
  }

  let pending: Promise<unknown> | undefined;

  const timer = setInterval(() => {
    if (pending) return;

    pending = (async () => {
      const rows = await pool.query(
        "SELECT id,event FROM media.outbox WHERE event->>'type'='photo.submitted' AND event->'data'->>'groupId'=$1",
        [group],
      );

      for (const row of rows.rows) await worker.process(row.event);
      await store.expireReservations(group);
      await uploads.cleanupExpired(group);
    })()
      .catch(() => console.error('Local demo worker retry pending'))
      .finally(() => {
        pending = undefined;
      });
  }, 1000);

  /** Stop the demo and delete the records it created. */
  async function close() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    await pending;
    await app.close();

    try {
      await pool.query(
        'DELETE FROM media.worker_receipts WHERE photo_id IN (SELECT id FROM media.photo_reservations WHERE group_id=$1)',
        [group],
      );

      await pool.query('DELETE FROM media.completion_receipts WHERE actor_id=$1', [user]);

      await pool.query(
        "DELETE FROM media.outbox WHERE event->'data'->>'groupId'=$1 OR event->'data'->>'policyId' IN (SELECT id::text FROM media.policies WHERE scope_id=$2)",
        [group, organizationId],
      );

      await pool.query('DELETE FROM media.photo_reservations WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.albums WHERE group_id=$1', [group]);
      await pool.query('DELETE FROM media.policy_receipts WHERE actor_id=$1', [user]);

      await pool.query(
        'DELETE FROM media.policy_audit WHERE policy_id IN (SELECT id FROM media.policies WHERE scope_id=$1)',
        [organizationId],
      );

      await pool.query('DELETE FROM media.policies WHERE scope_id=$1', [organizationId]);
    } finally {
      await pool.end();
    }
  }

  app.post('/__demo/stop', async (request, reply) => {
    if (request.headers['x-circleup-local-demo'] !== 'stop') return reply.code(403).send();
    reply.send({ stopping: true });

    setTimeout(() => {
      void close();
    }, 100);
  });

  process.once('SIGINT', () => {
    void close();
  });

  process.once('SIGTERM', () => {
    void close();
  });

  await app.listen({ host: '127.0.0.1', port: 17881 });
  console.log('Local album demo: loopback port 17881. Synthetic email code: 111222.');
}

void main().catch(() => {
  console.error(
    'Album demo setup failed; check dedicated DB migrations and local port availability',
  );

  process.exitCode = 1;
});
