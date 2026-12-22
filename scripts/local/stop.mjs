import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const state = JSON.parse(readFileSync('.tmp/local-app/runtime.json', 'utf8'));
if (state.directory !== resolve('.') || !Number.isSafeInteger(state.pid) ||
    !/^circleup-local-gateway-[0-9a-f-]+$/.test(state.container)) throw new Error('Invalid local runtime record');
try {
  const status = await (await fetch('http://127.0.0.1:5175/api/status')).json();
  if (status.instance !== state.instance) throw new Error('Local runtime identity mismatch');
  process.kill(state.pid, 'SIGTERM');
} catch (error) {
  if (!(error instanceof TypeError)) throw error;
  console.log('Local UI is not reachable; only its recorded gateway will be stopped.');
}
try { execFileSync('docker', ['rm', '--force', state.container], { stdio: 'ignore' }); }
catch { /* A graceful runtime may have already removed its own gateway. */ }
execFileSync('docker', ['compose', '-f', 'scripts/local/compose.yaml', 'stop'], { stdio: 'inherit' });
