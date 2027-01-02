import { identityEmail } from '../services/notifications/src/consumer.js';
import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { register } from '../services/notifications/src/routes.js';
import { deliver, localMailbox, processOne, receive, type Job } from '../services/notifications/src/delivery.js';

// Exercise HTTP and adapter behavior without touching a developer database.
const query = vi.hoisted(() => vi.fn());
vi.mock('../services/notifications/src/db.js', () => ({
  getPool: () => ({ query, connect: async () => ({ query, release: vi.fn() }) }), closePool: vi.fn(),
}));

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const user = '11111111-1111-4111-8111-111111111111';
const read = '/v1/notifications/' + id + '/read';
const device = '/v1/notifications/devices/' + id;
const prefs = '/v1/notifications/preferences';
let app: ReturnType<typeof Fastify>;
beforeEach(() => {
  query.mockReset();
  vi.stubEnv('CIRCLEUP_LOCAL','1');
  app = Fastify();
  register(app);
});
afterEach(async () => { await app.close(); vi.unstubAllEnvs(); });

it('serves local Swagger assets and only notification operations', async () => {
  expect((await app.inject('/docs')).body).toContain('SwaggerUIBundle');
  expect((await app.inject('/docs/swagger-ui-bundle.js')).statusCode).toBe(200);
  const spec = (await app.inject('/docs/openapi.json')).json();
  expect(Object.keys(spec.paths).sort()).toEqual(['/notifications','/notifications/children/{childId}/parent-lock','/notifications/devices/{deviceId}','/notifications/export',
    '/notifications/preferences','/notifications/push-key','/notifications/unread-count','/notifications/{notificationId}/read']);
  expect(spec.servers[0].url).toBe('/v1');
});

it('disables docs and writes outside local mode', async () => {
  vi.stubEnv('CIRCLEUP_LOCAL','0');
  const server = Fastify();
  register(server);
  expect((await server.inject('/docs')).statusCode).toBe(404);
  for (const url of [read,device,prefs])
    expect((await server.inject({method:'PUT',url})).statusCode).toBe(401);
  expect(query).not.toHaveBeenCalled();
  await server.close();
});

it('scopes reads to the local owner and hides unknown records',async () => {
  query.mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rowCount:0});
  for (const status of [204,404])
    expect((await app.inject({method:'PUT',url:read})).statusCode).toBe(status);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('user_id=$1 AND id=$2'),[user,id]);
});

it('rejects ambiguous platforms and incorrect preference types before SQL',async () => {
  for (const [url,payload] of [
    [device,{platform:'web',token:'1234567890123456'}],
    [device,{platform:'web',webPush:{endpoint:'/relative',p256dh:'key',auth:'auth'}}],
    [device,{platform:'web',webPush:{endpoint:'http://example.invalid',p256dh:'key',auth:'auth'}}],
    [device,{platform:'web',webPush:{endpoint:'https://example.invalid',p256dh:'key',auth:'auth'}}],
    [device,{platform:'web',webPush:{endpoint:'https://fcm.googleapis.com/fcm/send/a',p256dh:'key',auth:''}}],
    [device,{platform:'ios',token:'too short'}],
    [prefs,{email:'false',push:true,mutedGroupIds:[]}],
    [prefs,{email:true,push:true,mutedGroupIds:['invalid']}],
  ] as const) expect((await app.inject({method:'PUT',url,payload})).statusCode).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it('returns stored preferences and sanitizes failures', async () => {
  const payload = { email: false, push: true, mutedGroupIds: [id] };
  let failed = false;
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM notification_preferences')) {
      if (failed) throw Error('secret');
      return { rows: [payload] };
    }
    return { rows: [] };
  });
  expect((await app.inject({ method: 'PUT', url: prefs, payload })).json())
    .toEqual(payload);
  failed = true;
  const response = await app.inject({ method: 'PUT', url: prefs, payload });
  expect(response.statusCode).toBe(503);
  expect(response.body).not.toContain('secret');
  expect(query).toHaveBeenCalledWith('ROLLBACK');
});

it('reads only the signed-in member\'s preferences, with sender defaults and no caching', async () => {
  const saved = { email: true, push: false, mutedGroupIds: [id] };
  let reads = 0;
  query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM notification_preferences')) {
      reads++;
      if (reads === 3) throw Error('secret');
      return { rows: reads === 1 ? [saved] : [] };
    }
    return { rows: [] };
  });
  const own = await app.inject(prefs + '?userId=' + id);
  expect(own.json()).toEqual(saved);
  expect(own.headers['cache-control']).toBe('no-store');
  expect(query).toHaveBeenCalledWith(expect.stringContaining('user_id=$1'), [user]);
  expect((await app.inject(prefs)).json())
    .toEqual({ email: false, push: true, mutedGroupIds: [] });
  const failed = await app.inject(prefs);
  expect(failed.statusCode).toBe(503);
  expect(failed.body).not.toContain('secret');
  query.mockClear();
  vi.stubEnv('CIRCLEUP_LOCAL', '0');
  expect((await app.inject(prefs)).statusCode).toBe(401);
  expect(query).not.toHaveBeenCalled();
});
it('replaces mobile credentials on web registration and handles owner conflict',async () => {
  query.mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rowCount:0});
  const payload = {platform:'web',webPush:{endpoint:'https://fcm.googleapis.com/fcm/send/a',p256dh:'key',auth:'auth'}};
  for (const status of [204,404])
    expect((await app.inject({method:'PUT',url:device,payload})).statusCode).toBe(status);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('notification_devices.user_id=excluded.user_id'),
    [id,user,'web',null,'https://fcm.googleapis.com/fcm/send/a','key','auth']);
});

const job:Job = {event_id:id,kind:'otp.requested',reference_id:user,attempts:1};
const letter = {recipient:'a@example.org',subject:'Test',text:'fixture',expiresAt:Date.now()+60000};

it('queues references only and recognizes a duplicate receipt',async () => {
  const event = {id,type:'otp.requested',source:'identity',version:1,data:{deliveryId:user}} as const;
  query.mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rowCount:0});
  expect(await receive(event)).toBe('queued');
  expect(await receive(event)).toBe('duplicate');
  expect(query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT DO NOTHING'),[id,event.type,user]);
  expect(await receive({id,type:'invite.created',source:'groups',version:1,
    data:{inviteId:user,channel:'link'}})).toBe('ignored');
  expect(query).toHaveBeenCalledTimes(2);
});

it('deduplicates repeated delivery in the local mailbox',async () => {
  const box = localMailbox();
  for (const attempts of [1,2])
    expect(await deliver({...job,attempts},async () => letter,box)).toBe('sent');
  expect(box.read(letter.recipient)).toEqual([letter]);
  expect(box.read('someone@example.org')).toEqual([]);
  vi.stubEnv('NODE_ENV','production');
  expect(() => box.read(letter.recipient)).toThrow();
});

it('retries provider errors, caps attempts and drops expired mail',async () => {
  const mail = {send:vi.fn().mockRejectedValue(Error('offline'))};
  query.mockResolvedValueOnce({rows:[job]});
  expect(await processOne(async () => letter,mail)).toBe('pending');
  expect(query.mock.calls[1][1]).toEqual([id,1,'pending']);
  expect(await deliver({...job,attempts:3},async () => letter,mail)).toBe('failed');
  expect(await deliver(job,async () => ({...letter,expiresAt:0}),mail)).toBe('failed');
  expect(mail.send).toHaveBeenCalledTimes(2);
});

it.each(['production','staging'])('rejects fixed identity in %s even with local flag',async mode => {
  vi.stubEnv('NODE_ENV',mode);
  for (const url of [read,device,prefs,'/v1/notifications']) {
    const reply = await app.inject({method:url.endsWith('notifications') ? 'GET' : 'PUT',
      url,headers:{authorization:'Bearer invalid'}});
    expect(reply.statusCode).toBe(401);
  }
  expect(query).not.toHaveBeenCalled();
});

it.each(['production','staging',undefined])('fails closed for fixture delivery in %s',async mode => {
  const box = localMailbox();
  vi.stubEnv('NODE_ENV',mode);
  expect(box.clear).toThrow('Local only');
  expect(localMailbox).toThrow('Local only');
  expect(() => box.read(letter.recipient)).toThrow('Local only');
  await expect(box.send(id,letter)).rejects.toThrow('Local only');
  const send = vi.fn();
  await expect(identityEmail({send},id).send({...letter,code:'fixture'})).rejects.toThrow('Test only');
  expect(send).not.toHaveBeenCalled();
});
