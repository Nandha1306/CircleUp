import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';
import { checkDatabaseReady } from './db.js';

await start(
  'notifications',
  8107,
  register,
  checkDatabaseReady
);