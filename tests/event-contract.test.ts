import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { revocationEvent } from '../packages/events/contract.js';
import { EventStream } from '../packages/events/stream.js';

it('uses the existing session-revocation contract and rejects unknown/private fields and mismatched subjects', () => {
  const example = JSON.parse(readFileSync('docs v2/valkey-events.schema.json','utf8')).examples
    .find((event: { type: string }) => event.type === 'account.revoked');
  expect(revocationEvent(example)).toEqual(example);
  for (const change of [
    { id: 'bad' }, { source: 'other' }, { version: 2 }, { subject: '00000000-0000-4000-8000-000000000099' },
    { data: { ...example.data, dateOfBirth: '2000-01-01' } },
  ]) expect(() => revocationEvent({ ...example, ...change })).toThrow('INVALID_EVENT');
});

it('never silently downgrades production stream connections to plaintext', () => {
  expect(() => new EventStream('redis://untrusted.example:6379')).toThrow('TLS');
});
