import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = resolve(root, '.tmp/cu127');
const tasks = {
  'APP-US-032': 'APP_US_032_ACCEPTANCE',
  'APP-US-035': 'APP_US_035_ACCEPTANCE',
  'APP-US-034': 'APP_US_034_ACCEPTANCE',
  'APP-US-033': 'APP_US_033_ACCEPTANCE',
  'CU-060': 'CU060_ACCEPTANCE',
  'CU-075': 'CU075_INBOX_ACCEPTANCE',
};

const options = Object.create(null);
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index];
  if (!['--tasks', '--widths'].includes(name) || options[name] || !process.argv[index + 1]) {
    throw new Error('Usage: node scripts/verify-mohan-clients.mjs [--tasks APP-US-032,CU-060] [--widths 320,390,1280]');
  }
  options[name] = process.argv[index + 1].split(',');
}
const selected = options['--tasks'] ?? Object.keys(tasks);
const widths = (options['--widths'] ?? ['320', '390', '1280']).map(Number);
if (selected.some(task => !Object.hasOwn(tasks, task)) || new Set(selected).size !== selected.length ||
    widths.some(width => ![320, 390, 1280].includes(width)) || new Set(widths).size !== widths.length) {
  throw new Error('Select documented task IDs and distinct viewport widths from 320,390,1280.');
}

// Do not stop another worktree's runtime or compete for its fixed local ports.
try {
  await fetch('http://127.0.0.1:5175/api/status', { signal: AbortSignal.timeout(1500) });
  throw new Error('A local app already uses port 5175. Stop its owning runtime before this regression run.');
} catch (error) {
  if (!(error instanceof TypeError) && error.name !== 'TimeoutError') throw error;
}

await mkdir(directory, { recursive: true });
const runId = new Date().toISOString().replace(/[:.]/g, '-');
const runDirectory = resolve(directory, 'runs', runId);
await mkdir(runDirectory, { recursive: true });
const results = [];
const report = resolve(directory, 'report.json');
const baseEnv = { ...process.env, NODE_ENV: 'test' };
for (const key of Object.keys(baseEnv)) {
  if (/ACCEPTANCE|_CHECK_|_TEST$|CU127_VIEWPORT_WIDTH/.test(key)) delete baseEnv[key];
}

function redact(text) {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
    .replace(/((?:password|secretKey|authorization|(?:set-)?cookie|access[_-]?token|refresh[_-]?token|idempotencyKey)["']?\s*[:=]\s*)(?:'[^']*'|"[^"]*"|[^,\s}]+)/gi, '$1[redacted]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[redacted-jwt]');
}

async function run(args, env, logPath, timeoutMs) {
  const log = createWriteStream(logPath);
  const child = spawn(process.execPath, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const pending = new Map();
  for (const stream of [child.stdout, child.stderr]) {
    pending.set(stream, '');
    stream.on('data', chunk => {
      const lines = (pending.get(stream) + chunk.toString()).split(/\r?\n/);
      pending.set(stream, lines.pop());
      for (const line of lines) log.write(redact(line) + '\n');
    });
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
  const exitCode = await new Promise(resolveExit => {
    child.once('error', () => resolveExit(-1));
    child.once('close', code => resolveExit(code ?? -1));
  });
  clearTimeout(timer);
  for (const line of pending.values()) if (line) log.write(redact(line) + '\n');
  await new Promise(done => log.end(done));
  return { exitCode, timedOut, pid: child.pid };
}

for (const task of selected) {
  for (const width of widths) {
    const startedAt = new Date().toISOString();
    const name = `${task}-${width}`;
    console.log(`RUN ${name}`);
    const log = resolve(runDirectory, name + '.log');
    const result = await run(['--import', 'tsx', 'scripts/local/app.mts'], {
      ...baseEnv, [tasks[task]]: '1', CU127_VIEWPORT_WIDTH: String(width), CU127_RUN_ID: runId,
    }, log, 240000);
    let cleanup = { exitCode: -1 };
    try {
      const state = JSON.parse(await readFile(resolve(root, '.tmp/local-app/runtime.json'), 'utf8'));
      if (state.directory === resolve(root) && state.pid === result.pid) {
        cleanup = await run(['scripts/local/stop.mjs'], baseEnv,
          resolve(runDirectory, name + '-cleanup.log'), 60000);
      }
    } catch { /* A failed startup might not have created a runtime record. */ }
    const status = result.exitCode === 0 && !result.timedOut && cleanup.exitCode === 0 ? 'passed' : 'failed';
    results.push({ task, width, status, exitCode: result.exitCode, timedOut: result.timedOut,
      cleanupExitCode: cleanup.exitCode, startedAt, finishedAt: new Date().toISOString(),
      log: `.tmp/cu127/runs/${runId}/${name}.log`, physicalPhone: false });
    const snapshot = JSON.stringify({ runId, results }, null, 2) + '\n';
    await writeFile(resolve(runDirectory, 'report.json'), snapshot);
    await writeFile(report, snapshot);
    console.log(`${status.toUpperCase()} ${name}; report: .tmp/cu127/report.json`);
    if (status !== 'passed') process.exit(1);
  }
}
console.log(`CU-127 browser regression passed ${results.length} cases. Physical-phone and full accessibility acceptance remain pending.`);
