import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { createBrevoMailerFromEnv } from '../services/notifications/src/brevo.js';
import { webAddress } from '../services/notifications/src/invite-emails.js';

// Parse a dedicated file without changing process.env or starting any worker.
// Constructing the adapter validates syntax; only its send() method can use HTTP.
try {
  const env = parseEnv(readFileSync(process.argv[2] ?? '.env.invitation-email.local', 'utf8'));
  const required = ['BREVO_API_KEY', 'BREVO_SENDER_EMAIL', 'MEMBER_WEB_ORIGIN'];
  const missing = required.filter(name => !env[name]?.trim());

  if (missing.length) {
    console.error('Missing configuration names: ' + missing.join(', '));
    process.exitCode = 1;
  } else {
    createBrevoMailerFromEnv(env);
    const origin = webAddress(env.MEMBER_WEB_ORIGIN);

    if (new URL(origin).protocol !== 'https:') {
      throw new Error('Deployment requires HTTPS');
    }

    console.log('Local invitation configuration syntax: READY');
    console.log('No network request, database connection, worker startup or email send performed.');
    console.log('Provider authentication, sender verification and deployment dependencies remain unchecked.');
  }
} catch {
  // Errors can contain a path, URL or credential. Never print their raw message.
  console.error('Configuration invalid or unreadable. Check the private file, sender syntax, sender name and HTTPS origin.');
  process.exitCode = 1;
}
