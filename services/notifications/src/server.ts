import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('notifications', 8107, register);
