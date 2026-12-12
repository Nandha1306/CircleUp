import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('rules', 8103, register);
