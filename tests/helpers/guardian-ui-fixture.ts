import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import pg from 'pg';
import { register, type IdentityDependencies } from '../../services/identity/src/routes';
import { RegistrationService } from '../../services/identity/src/registration/service';
import { PostgresRegistrationRepository } from '../../services/identity/src/registration/repository';
import { migrateIdentity } from '../../services/identity/src/registration/migrate';
import { SessionService } from '../../services/identity/src/sessions/service';
import { SessionRepository } from '../../services/identity/src/sessions/repository';
import { GuardianService } from '../../services/identity/src/guardians/service';
import { GuardianRepository } from '../../services/identity/src/guardians/repository';
import { testCertificates, testTokens } from './identity-fixtures';

/** Dedicated disposable database: the production age policy and real accounts are never edited. */
export async function guardianUiFixture(adminUrl: string) {
  const source = new URL(adminUrl);
  if (source.pathname !== '/postgres' || !['127.0.0.1', 'localhost'].includes(source.hostname)) {
    throw new Error('CU-113 fixtures require an isolated loopback PostgreSQL instance with postgres as the bootstrap database');
  }
  const keys = await testTokens();
  const certificates = testCertificates();
  // Identity deliberately requires this owner name. CREATE must succeed: an existing database is never adopted or removed.
  const database = 'circleup_identity';
  const bootstrap = new pg.Pool({ connectionString: adminUrl, connectionTimeoutMillis: 5000 });
  try { await bootstrap.query(`CREATE DATABASE ${database}`); }
  catch (error) { await bootstrap.end(); throw error; }
  const url = new URL(adminUrl);
  url.pathname = '/' + database;
  const pool = new pg.Pool({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
  const clientEnds = new Set<Promise<void>>();
  pool.on('connect', client => {
    const ended = new Promise<void>(resolve => client.once('end', () => resolve()));
    clientEnds.add(ended);
    void ended.then(() => clientEnds.delete(ended));
  });

  async function closeDatabase() {
    try {
      await pool.end();
      // Pool removal can finish before the underlying client socket emits end.
      // Wait for our clients instead of force-terminating a closing connection.
      await Promise.all(clientEnds);
      await bootstrap.query(`DROP DATABASE ${database}`);
    } finally {
      await bootstrap.end();
    }
  }
  const mailbox = new Map<string, string>();
  const sessions = new SessionService(new SessionRepository(pool), keys.tokens);
  const registration = new RegistrationService(new PostgresRegistrationRepository(pool), randomBytes(32));
  const guardians = new GuardianService(new GuardianRepository(pool));
  const app = Fastify({ https: { key: certificates.read('server-key.pem'), cert: certificates.read('server.pem') } });
  const dependencies: IdentityDependencies = {
    registration, sessions, guardians,
    delivery: { send: async message => { mailbox.set(message.recipient.toLowerCase(), message.code); } },
    session: (account, writer) => sessions.create(account, writer), webOrigin: 'https://localhost',
  };
  try {
    await migrateIdentity(pool);
    // Only this test region permits teen registration; the global default stays at 18.
    await pool.query(`INSERT INTO identity.policies(scope_type,scope_id,version,age_min,age_max)
      VALUES('region','QT',1,13,90)`);
    register(app, dependencies);
  } catch (error) {
    try { await app.close(); } finally { await closeDatabase(); }
    throw error;
  }

  return {
    app, pool, sessions, registration, guardians, keys, mailbox,
    code(email: string) {
      const code = mailbox.get(email.toLowerCase());
      if (!code) throw new Error('No code in the synthetic mailbox');
      return code;
    },
    async serve(bundle: string) {
      app.get('/', async (_request, reply) => reply.type('text/html').send(
        '<!doctype html><html><body><div id="root"></div><script type="module" src="/screen.js"></script></body></html>'));
      app.get('/screen.js', async (_request, reply) => reply.type('text/javascript').send(bundle));
      const origin = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('127.0.0.1', 'localhost');
      dependencies.webOrigin = origin;
      return origin;
    },
    async close() {
      try { await app.close(); }
      finally {
        await closeDatabase();
        mailbox.clear();
      }
    },
  };
}
