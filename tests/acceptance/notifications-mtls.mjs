import { testCertificates } from '../helpers/identity-fixtures.ts';
import { execFileSync } from 'node:child_process';
import { get } from 'node:https';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import assert from 'node:assert/strict';

const certs = testCertificates();
const docker = (...args) => execFileSync('docker',args,{encoding:'utf8'}).trim();
let id;
try {
  // Only mount server material. Client and CA signing keys stay outside the image.
  const mounts = [['server','cert'],['server-key','key'],['ca','ca']].flatMap(([file,target]) =>
    ['-v',join(certs.directory,file+'.pem')+':/run/tls/'+target+'.pem:ro']);
  id = docker('run','--rm','-d','-p','127.0.0.1::8107',...mounts,'circleup-notifications:ni-a02-verified');
  const port = Number(docker('port',id,'8107/tcp').split(':').pop());
  const call = (client,path) => new Promise((resolve,reject) => {
    const options = {hostname:'127.0.0.1',port,path,agent:false,ca:certs.read('ca.pem'),
      ...(client && {cert:certs.read('groups.pem'),key:certs.read('groups-key.pem')})};
    get(options,response=>{response.resume();resolve(response.statusCode);}).on('error',reject);
  });
  await pause(3000);
  assert.equal(await call(true,'/healthz'),200);
  await assert.rejects(call(false,'/healthz'),/certificate required|alert handshake failure|socket hang up/i);
  assert.equal(await call(true,'/v1/notifications'),401);
  assert.equal(await call(true,'/readyz'),503);
  console.log('Docker mTLS passed with temporary CA. Missing JWT denied and missing DB unready.');
} finally {
  if (id) docker('stop',id);
  rmSync(certs.directory,{recursive:true,force:true});
}
