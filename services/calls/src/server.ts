import { start } from '../../../packages/server/index.js';
import { liveKitConfig } from './livekit.js';
import { register } from './routes.js';

// Fail here with a clear message instead of starting a service that cannot work.
if (!process.env.CALLS_DATABASE_URL) throw new Error('CALLS_DATABASE_URL is required');
liveKitConfig();

await start('calls', 8109, app => register(app));
