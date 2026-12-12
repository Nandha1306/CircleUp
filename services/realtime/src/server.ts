import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('realtime', 8104, register);
