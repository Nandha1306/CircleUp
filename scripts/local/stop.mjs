import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { cleanupTargets } from './cleanup.mjs';

const state = JSON.parse(readFileSync('.tmp/local-app/runtime.json', 'utf8'));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const ids = docker('ps', '-aq').split(/\s+/).filter(Boolean);
const containers = ids.length ? JSON.parse(docker('inspect', ...ids)) : [];
const targets = cleanupTargets(state, resolve('.'), containers);

try {
  const response = await fetch(`http://127.0.0.1:${state.ports.dashboard}/api/status`, {
    signal: AbortSignal.timeout(5000),
  });
  const status = await response.json();
  if (status.instance !== state.instance) throw new Error('Local runtime identity mismatch');
  process.kill(state.pid, 'SIGTERM');
} catch (error) {
  if (!(error instanceof TypeError)) throw error;
  console.log('Local UI is unreachable; stopping only ownership-checked recorded resources.');
}

// Exact inspected IDs only; never remove containers, networks or volumes.
for (const id of targets) {
  try { docker('stop', id); }
  catch (error) {
    if (!String(error).includes('No such container')) throw error;
  }
}
