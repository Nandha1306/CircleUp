import { start } from '../../../packages/server/index.js';
import { register } from './routes.js';

// Expenses HTTP service on port 8108.
await start('expenses', 8108, register);
