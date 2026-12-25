import { configuredDependencies } from './bootstrap.js';
import { createRealtime } from './app.js';

/** Run HTTP/socket separately from event workers and one-off migrations. */
async function main(): Promise<void> {
  const dependencies = await configuredDependencies();
  let app;

  try {
    await dependencies.ready();
    const local = process.env.CIRCLEUP_LOCAL === '1';

    app = createRealtime(dependencies, local);
    await app.listen({ port: 8104, host: local ? '127.0.0.1' : '0.0.0.0' });

    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => void app!.close());
    }

    console.log('Realtime listening on port 8104');
  } catch (error) {
    if (app) {
      await app.close();
    } else {
      await dependencies.close();
    }

    throw error;
  }
}

void main().catch(() => {
  console.error('Realtime startup failed; check configuration and dependencies');
  process.exitCode = 1;
});
