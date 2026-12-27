import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

if (!process.env.ADMIN_DATABASE_URL) throw new Error('ADMIN_DATABASE_URL is required');

// Admin HTTP service on port 8111.
await start('admin', 8111, app => register(app));
