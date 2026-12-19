import { readFileSync } from 'node:fs';

// Use the same explicit service inventory as gateway routing and validation.
const names = Object.keys(JSON.parse(readFileSync('packages/service-inventory.json', 'utf8')));
const serviceName = process.argv[2];
if (!names.includes(serviceName)) {
  throw new Error('Choose one service: ' + names.join(', '));
}
process.env.CIRCLEUP_LOCAL = '1';
void import('../services/' + serviceName + '/src/server.ts');
