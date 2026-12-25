import { startMembership } from './membership.js';
import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

// HTTP API on 8102, plus the private gRPC membership server.
await start('groups', 8102, register);
const { server } = await startMembership();
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.forceShutdown());
