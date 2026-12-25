import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

// Entry point: start the Location service on port 8105.
await start('location', 8105, register);
