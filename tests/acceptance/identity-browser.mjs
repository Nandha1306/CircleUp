// Test only. Use the existing Identity test providers and a disposable local database.
// This does not start a new public endpoint for fetching mail or authentication codes.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash, X509Certificate } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import Fastify from 'fastify';
import { testCertificates, testTokens } from '../helpers/identity-fixtures.ts';
import { createIdentityPool } from '../../services/identity/src/registration/database.ts';
import { migrateIdentity } from '../../services/identity/src/registration/migrate.ts';
import { PostgresRegistrationRepository } from '../../services/identity/src/registration/repository.ts';
import { RegistrationService } from '../../services/identity/src/registration/service.ts';
import { SessionRepository } from '../../services/identity/src/sessions/repository.ts';
import { SessionService } from '../../services/identity/src/sessions/service.ts';
import { FakeOtpMailbox } from '../../services/identity/src/otp-delivery.ts';
import { register } from '../../services/identity/src/routes.ts';

if (process.env.NODE_ENV === 'production' || process.env.IDENTITY_DB_TEST !== '1'
  || new URL(process.env.IDENTITY_DATABASE_URL).hostname !== '127.0.0.1') {
  throw Error('Requires an explicit disposable loopback Identity database');
}
process.env.NODE_ENV = 'test';
const require = createRequire(new URL('../../.tmp/ni-acceptance/package.json',import.meta.url));
const { chromium } = require('playwright-core');
const pool = createIdentityPool();
const certs = testCertificates();
const cert = certs.read('server.pem');
const app = Fastify({https:{key:certs.read('server-key.pem'),cert}});
const mailbox = new FakeOtpMailbox();
let browser;
try {
  await migrateIdentity(pool);
  const keys = await testTokens();
  const sessions = new SessionService(new SessionRepository(pool),keys.tokens,Date.now);
  const registration = new RegistrationService(new PostgresRegistrationRepository(pool),randomBytes(32));

  // Choose an available port before configuring Identity's exact origin check.
  const socket = createServer();
  await new Promise((resolve,reject) => socket.once('error',reject).listen(0,'127.0.0.1',resolve));
  const {port} = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const origin = 'https://127.0.0.1:'+port;
  register(app,{registration,sessions,delivery:mailbox,webOrigin:origin,
    session:(account,writer) => sessions.create(account,writer)});
  app.get('/',async (_,reply) => reply.type('text/html').send(readFileSync('apps/web/dist/index.html')));
  app.get('/assets/:file',async (request,reply) => {
    const {file} = request.params;
    if (!/^[\w-]+\.(css|js)$/.test(file)) return reply.code(404).send();
    return reply.type(file.endsWith('.js') ? 'application/javascript' : 'text/css')
      .send(readFileSync('apps/web/dist/assets/'+file));
  });
  await app.listen({host:'127.0.0.1',port});
  // Trust only the temporary test server certificate in this fresh Chrome process.
  const spki = new X509Certificate(cert).publicKey.export({format:'der',type:'spki'});
  const pin = createHash('sha256').update(spki).digest('base64');
  browser = await chromium.launch({channel:'chrome',args:['--ignore-certificate-errors-spki-list='+pin]});
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const address = randomUUID()+'@example.test';
  const click = name => page.getByRole('button',{name,exact:true}).click();
  const submit = async (label,path,status) => {
    const pending = page.waitForResponse(origin+'/v1/auth/'+path);
    await click(label);
    const response = await pending;
    assert.equal(response.status(),status,path);
    if (status === 200) assert.equal('refreshToken' in await response.json(),false);
  };
  await page.goto(origin);
  await page.getByLabel('Email').fill(address);
  await page.getByLabel('New member').check();
  await submit('Request email code','otp/request',202);
  await page.getByLabel('Email code').fill(mailbox.read(address)[0].code);
  await page.getByLabel('Display name').fill('Browser fixture');
  await page.getByLabel('Date of birth').fill('2000-01-01');
  await page.getByLabel('Region').fill('IN');
  await page.getByLabel('I accept the terms').check();
  await submit('Verify','otp/verify',200);
  const cookies = async () => (await page.context().cookies()).filter(c => c.name.startsWith('circleup_'));
  const before = await cookies();
  assert.equal(before.length,2);
  assert.ok(before.every(c => c.secure && c.httpOnly && c.sameSite === 'Strict'));
  await submit('Refresh session','session/refresh',200);
  const after = await cookies();
  assert.equal(after.length,2);
  assert.ok(after.every(c => before.some(prev => prev.name === c.name && prev.value !== c.value)));
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length),0);
  await submit('Sign out','session',204);
  await page.getByText('Request email code').waitFor();
  assert.equal((await cookies()).length,0);
  console.log('Chrome HTTPS signup, secure cookies, rotation and logout passed with Identity and PostgreSQL. Fake mailbox.');
} finally {
  mailbox.clear();
  await browser?.close();
  await app.close();
  await pool.end();
  rmSync(certs.directory,{recursive:true,force:true});
}
