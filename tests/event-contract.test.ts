import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { becameAdultEvent, revocationEvent } from '../packages/events/contract.js';
import { EventStream } from '../packages/events/stream.js';
import type { RevocationRepository } from '../services/realtime/src/events/repository.js';
import { RevocationConsumer } from '../services/realtime/src/events/consumer.js';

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

it('accepts a "now 18" event with only ids, and Realtime passes over it', async () => {
  const example = JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8')).examples
    .find((event: { type: string }) => event.type === 'member.became_adult');
  expect(becameAdultEvent(example)).toEqual(example);
  for (const change of [
    { source: 'groups' }, { subject: '00000000-0000-4000-8000-000000000099' },
    { data: { ...example.data, dateOfBirth: '2008-03-10' } },
  ]) expect(() => becameAdultEvent({ ...example, ...change })).toThrow('INVALID_EVENT');

  const repository = { apply: vi.fn(), failed: vi.fn() };
  const stream = { ack: vi.fn(), deadLetter: vi.fn() };
  const consumer = new RevocationConsumer(
    repository as unknown as RevocationRepository, stream as unknown as EventStream, 'test');
  await consumer.process({ id: '1-0', body: JSON.stringify(example) });
  expect(stream.ack).toHaveBeenCalledWith('1-0');
  expect(repository.apply).not.toHaveBeenCalled();
  expect(repository.failed).not.toHaveBeenCalled();
});
