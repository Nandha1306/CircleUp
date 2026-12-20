import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { register } from '../services/notifications/src/routes.js';

// Exercise HTTP and adapter behavior without touching a developer database.
const query = vi.hoisted(() => vi.fn());
vi.mock('../services/notifications/src/db.js', () => ({
  getPool: () => ({query}), closePool: vi.fn(),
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
  expect(Object.keys(spec.paths).sort()).toEqual(['/notifications','/notifications/devices/{deviceId}',
    '/notifications/preferences','/notifications/{notificationId}/read']);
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
    [device,{platform:'ios',token:'too short'}],
    [prefs,{email:'false',push:true,mutedGroupIds:[]}],
    [prefs,{email:true,push:true,mutedGroupIds:['invalid']}],
  ] as const) expect((await app.inject({method:'PUT',url,payload})).statusCode).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it('returns stored preferences and sanitizes failures',async () => {
  const payload = {email:false,push:true,mutedGroupIds:[id]};
  query.mockResolvedValueOnce({rows:[payload]}).mockRejectedValueOnce(Error('secret'));
  expect((await app.inject({method:'PUT',url:prefs,payload})).json()).toEqual(payload);
  const response = await app.inject({method:'PUT',url:prefs,payload});
  expect(response.statusCode).toBe(503);
  expect(response.body).not.toContain('secret');
});

it('replaces mobile credentials on web registration and handles owner conflict',async () => {
  query.mockResolvedValueOnce({rowCount:1}).mockResolvedValueOnce({rowCount:0});
  const payload = {platform:'web',webPush:{endpoint:'https://example.org',p256dh:'key',auth:'auth'}};
  for (const status of [204,404])
    expect((await app.inject({method:'PUT',url:device,payload})).statusCode).toBe(status);
  expect(query).toHaveBeenCalledWith(expect.stringContaining('notification_devices.user_id=excluded.user_id'),
    [id,user,'web',null,'https://example.org','key','auth']);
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
