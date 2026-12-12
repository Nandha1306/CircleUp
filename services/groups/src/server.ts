import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('groups', 8102, register);
