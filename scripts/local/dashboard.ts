import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { TOTP } from 'otpauth';
import type { FakeOtpMailbox } from '../../services/identity/src/otp-delivery';
import type { localMailbox } from '../../services/notifications/src/delivery';

/** Developer tools stay on loopback, outside the product and gateway routes. */
export async function localDashboard(options: {
  instance: string;
  port?: number;
  memberPort?: number;
  adminPort?: number;
  mailbox: FakeOtpMailbox;
  /** Invitation emails to demo addresses; they hold no private link. */
  invitations?: Pick<ReturnType<typeof localMailbox>, 'read'>;
  authenticator: TOTP;
  accounts: { email: string; name: string }[];
  workerStatus(): string;
}) {
  const server = createServer((request, reply) => {
    const port = (server.address() as AddressInfo).port;
    const memberUrl = `http://localhost:${options.memberPort ?? 5173}`;
    const adminUrl = `http://localhost:${options.adminPort ?? 5174}`;

    if (
      ![`localhost:${port}`, `127.0.0.1:${port}`].includes(request.headers.host ?? '') ||
      request.headers['sec-fetch-site'] === 'cross-site' ||
      request.method !== 'GET'
    ) {
      reply.writeHead(403).end();
      return;
    }

    reply.setHeader('Cache-Control', 'no-store');
    reply.setHeader('X-Content-Type-Options', 'nosniff');

    reply.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );

    const url = new URL(request.url ?? '/', `http://localhost:${port}`);

    if (url.pathname === '/api/status') {
      reply.setHeader('Content-Type', 'application/json');

      reply.end(
        JSON.stringify({
          instance: options.instance,
          accounts: options.accounts,
          authenticatorCode: options.authenticator.generate(),
          workers: options.workerStatus(),
        }),
      );

      return;
    }

    if (url.pathname === '/api/mailbox') {
      reply.setHeader('Content-Type', 'application/json');

      const messages = options.mailbox
        .read(url.searchParams.get('email') ?? '')
        .filter(item => item.expiresAt > Date.now())
        .map(item => ({ code: item.code }));

      reply.end(JSON.stringify(messages));
      return;
    }

    if (url.pathname === '/api/invitations') {
      reply.setHeader('Content-Type', 'application/json');

      const letters = options.invitations?.read((url.searchParams.get('email') ?? '').toLowerCase());
      reply.end(JSON.stringify((letters ?? []).map(({ subject, text }) => ({ subject, text }))));
      return;
    }

    if (url.pathname !== '/') {
      reply.writeHead(404).end();
      return;
    }

    reply.setHeader('Content-Type', 'text/html; charset=utf-8');

    reply.end(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CircleUp local workspace</title><style>
body{background:#f5efe5;color:#181818;font:16px/1.6 system-ui;margin:32px auto;padding:0 20px;max-width:900px}h1{font-size:36px}section{background:#fffaf2;padding:24px;border-radius:20px;margin:20px 0}a,button{display:inline-block;background:#181818;color:#fffaf2;padding:12px 18px;border-radius:10px;border:0;text-decoration:none;margin:4px}input,select{font:inherit;padding:10px;border:1px solid #c5b9a7;border-radius:10px;max-width:100%;box-sizing:border-box}code{font-size:24px;letter-spacing:4px}label{display:block;margin:10px 0}small{color:#756f66}</style>
<h1>circleup. <small>Local workspace</small></h1><p>Real local services and databases. Email delivery and seeded accounts below are development fixtures.</p>
<section><h2>Open the apps</h2><a href="${memberUrl}" target="_blank" rel="noopener">Member app</a><a href="${adminUrl}" target="_blank" rel="noopener">Admin app</a><p id="workers">Checking workers…</p></section>
<section><h2>Sign in</h2><p>Enter a demo email in the member app and click Request code. Read the code here, then verify it in the app. Existing demo accounts need no new profile.</p><label>Demo account <select id="accounts"></select></label><label>Email <input id="email" type="email" size="42"></label><button id="read">Read local email code</button><p id="otp" role="status">Request a code in the app first.</p><button id="invites">Read invitation emails</button><p id="invite-mail" role="status" style="white-space:pre-line"></p></section>
<section><h2>Admin access</h2><p>Use the first demo account in the admin app. Verify its email code, then enter this development authenticator code:</p><code id="mfa"></code><p>The seeded admin can edit Groups, Location and Media policies.</p></section>
<section><h2>Try the connected features</h2><p>The demo circle has three members, a sample photo and map pin. Create circles, invite another account, share a location, upload/download processed images and open Notifications.</p><p>Identity-policy and aggregate-audit backends are unfinished and omitted from this local admin menu. Native Android needs an installed development build; these links are browser access.</p></section>
<script>
const email=document.getElementById('email'),select=document.getElementById('accounts');
async function status(){const value=await(await fetch('/api/status')).json();document.getElementById('mfa').textContent=value.authenticatorCode;document.getElementById('workers').textContent='Background workers: '+value.workers;if(!select.options.length){for(const account of value.accounts){const option=document.createElement('option');option.value=account.email;option.textContent=account.name+' · '+account.email;select.append(option)}email.value=select.value}}
select.addEventListener('change',()=>{email.value=select.value});
document.getElementById('read').addEventListener('click',async()=>{const items=await(await fetch('/api/mailbox?email='+encodeURIComponent(email.value.trim()))).json();document.getElementById('otp').textContent=items.length?'Latest code: '+items.at(-1).code:'No current code. Request one in the app first.'});
document.getElementById('invites').addEventListener('click',async()=>{const items=await(await fetch('/api/invitations?email='+encodeURIComponent(email.value.trim()))).json();document.getElementById('invite-mail').textContent=items.length?items.map(item=>item.subject+'\\n'+item.text).join('\\n\\n'):'No invitation email for this address.'});
status();setInterval(status,10000);
</script></html>`);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 5175, '127.0.0.1', resolve);
  });

  return server;
}
