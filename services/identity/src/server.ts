import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('identity', 8101, register);
