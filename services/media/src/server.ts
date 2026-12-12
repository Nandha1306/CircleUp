import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('media', 8106, register);
