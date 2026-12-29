import { readFile, writeFile } from 'node:fs/promises';
import { cpus, hostname, platform, release, totalmem } from 'node:os';
import { pathToFileURL } from 'node:url';

/** Measure real HTTP replies. Credentials stay in memory and never enter the report. */
export async function runLoad({ baseUrl, credentials, path, tiers = [10, 50, 100, 200], rounds = 5 }) {
  const base = new URL(baseUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
    throw Error('Load tests must target the local app');
  }
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 100) throw Error('Use 1–100 rounds');
  if (!path.startsWith('/v1/') || path.startsWith('//')) throw Error('Use a /v1/ endpoint');
  if (new Set(credentials.map(user => user.userId)).size !== credentials.length ||
      credentials.some(user => !user.userId || typeof user.token !== 'string' || !user.token)) {
    throw Error('Provide distinct authenticated users');
  }

  const results = [];
  for (const users of tiers) {
    if (!Number.isInteger(users) || users < 1 || users > credentials.length) {
      throw Error('Not enough distinct users for the requested tier');
    }

    const times = [];
    const statuses = {};
    const started = performance.now();
    await Promise.all(credentials.slice(0, users).map(async user => {
      for (let round = 0; round < rounds; round++) {
        const before = performance.now();
        let status = 'network';
        try {
          const response = await fetch(new URL(path, base), {
            headers: { authorization: 'Bearer ' + user.token },
            signal: AbortSignal.timeout(15_000),
          });
          await response.arrayBuffer();
          status = String(response.status);
        } catch {
          // Network errors count as failed requests and retain their measured wait.
        }
        times.push(performance.now() - before);
        statuses[status] = (statuses[status] ?? 0) + 1;
      }
    }));

    const elapsedMs = performance.now() - started;
    times.sort((left, right) => left - right);
    const percentile = fraction => Number(times[Math.max(0, Math.ceil(times.length * fraction) - 1)].toFixed(2));
    results.push({
      users, requests: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
      maxMs: percentile(1), elapsedMs: Number(elapsedMs.toFixed(2)),
      requestsPerSecond: Number((times.length * 1000 / elapsedMs).toFixed(2)),
      errors: Object.entries(statuses).filter(([status]) => !/^2\d\d$/.test(status))
        .reduce((sum, [, count]) => sum + count, 0),
      statuses,
    });
  }

  return {
    measuredAt: new Date().toISOString(), endpoint: path,
    machine: {
      hostname: hostname(), platform: platform(), release: release(), node: process.version,
      cpu: cpus()[0]?.model, logicalCpus: cpus().length, memoryGiB: Number((totalmem() / 2 ** 30).toFixed(1)),
    },
    rounds, results,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , baseUrl, credentialsFile, outputFile] = process.argv;
  if (!baseUrl || !credentialsFile || !outputFile) {
    throw Error('Usage: node scripts/load/run.mjs BASE_URL CREDENTIALS_JSON OUTPUT_JSON');
  }
  const credentials = JSON.parse(await readFile(credentialsFile, 'utf8'));
  const report = await runLoad({
    baseUrl, credentials, path: '/v1/notifications/unread-count',
  });
  await writeFile(outputFile, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
