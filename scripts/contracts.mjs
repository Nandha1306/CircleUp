import { readFileSync } from 'node:fs';
import SwaggerParser from '@apidevtools/swagger-parser';
import protobuf from 'protobufjs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const spec = await SwaggerParser.validate('docs v2/openapi.json');
// Explicit ports preserve addresses when a service is removed from the design.
const inventory = JSON.parse(readFileSync('packages/service-inventory.json', 'utf8'));
const ports = new Set(Object.values(inventory));
if ('rules' in inventory || ports.has(8103)) throw new Error('Retired Rules runtime is registered');
for (const methods of Object.values(spec.paths)) {
  for (const operation of Object.values(methods)) {
    const port = operation['x-upstream-port'];
    if (!ports.has(port) && ![8108, 8109, 8110, 8111].includes(port)) {
      throw new Error(operation.operationId + ' has an unknown upstream port');
    }
  }
}
const events = JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8'));
const ajv = new Ajv({ strict: false });
addFormats(ajv);
const valid = ajv.compile(events);
for (const event of events.examples) {
  if (!valid(event)) throw new Error(ajv.errorsText(valid.errors));
  if (valid({ ...event, data: {} })) throw new Error('Empty payload accepted: ' + event.type);
}
const rpc = await protobuf.load('docs v2/internal.proto');
rpc.resolveAll();
if (rpc.lookup('circleup.internal.v1.PolicyService')) {
  throw new Error('A centralized policy RPC remains in the contract');
}
console.log(Object.keys(spec.paths).length, 'paths and', events.examples.length, 'event examples validated. RPC types resolved.');
