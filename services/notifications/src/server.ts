import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { checkDatabaseReady } from './db.js';

// Entry point: start the Notifications API on port 8107; readiness checks the database.
await start('notifications', 8107, register, checkDatabaseReady);
