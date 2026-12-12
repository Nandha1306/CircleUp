import { readFileSync } from 'node:fs';
import SwaggerParser from '@apidevtools/swagger-parser';
import protobuf from 'protobufjs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const spec = await SwaggerParser.validate('docs v2/openapi.json');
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
console.log(Object.keys(spec.paths).length, 'paths and', events.examples.length, 'event examples validated. RPC types resolved.');
