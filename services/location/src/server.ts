import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

await start('location', 8105, register);
