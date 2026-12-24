import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('expenses', 8108, register);
