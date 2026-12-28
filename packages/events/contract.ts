import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

/** Identity announces that a login session was revoked. */
export interface RevocationEvent {
  id: string;
  type: 'account.revoked';
  version: 1;
  source: 'identity';
  occurredAt: string;
  subject: string;
  requestId: string;
  data: { userId: string; sessionId: string };
}

/** Identity announces that a member who had a parent request or link is now 18. */
export interface BecameAdultEvent {
  id: string;
  type: 'member.became_adult';
  version: 1;
  source: 'identity';
  occurredAt: string;
  subject: string;
  requestId: string;
  data: { userId: string };
}

/** Identity announces that a policy changed. */
export interface IdentityPolicyEvent {
  id: string;
  type: 'policy.changed';
  version: 1;
  source: 'identity';
  occurredAt: string;
  subject: string;
  requestId: string;
  data: { policyId: string; revision: number; scope?: PolicyEventScope };
}

/** Where the changed policy applies. */
export type PolicyEventScope =
  { type: 'global' } | { type: 'region' | 'organization'; id: string };

/** A policy.changed event from any service that owns a policy. */
export type DomainPolicyEvent = Omit<IdentityPolicyEvent, 'source'> & {
  source: 'identity' | 'groups' | 'location' | 'media' | 'calls';
};

/** Metadata-only event emitted when a consented, fixed-destination alert is reached. */
export interface LocationArrivalEvent {
  id: string;
  type: 'location.arrival';
  version: 1;
  source: 'location';
  occurredAt: string;
  subject: string;
  requestId: string;
  data: {
    groupId: string;
    shareId: string;
    alertId: string;
    arrivedUserId: string;
  };
}

const ajv = new Ajv({ strict: false });
addFormats(ajv);

const validate = ajv.compile(
  JSON.parse(readFileSync('docs v2/valkey-events.schema.json', 'utf8'))
);

/** Reject an event that breaks the shared JSON schema or is over 16 KB. */
export function validateEventEnvelope(value: unknown): void {
  if (!validate(value) || Buffer.byteLength(JSON.stringify(value)) > 16_384) {
    throw new Error('INVALID_EVENT');
  }
}

/** Check that a value is a genuine Identity policy.changed event. */
export function identityPolicyEvent(value: unknown): IdentityPolicyEvent {
  if (!validate(value)) throw new Error('INVALID_EVENT');
  const event = value as IdentityPolicyEvent;

  if (
    event.type !== 'policy.changed' ||
    event.source !== 'identity' ||
    event.subject !== event.data.policyId ||
    event.requestId.length > 200
  ) {
    throw new Error('INVALID_EVENT');
  }

  return event;
}

/** Scope metadata invalidates authorized views; policy values remain with their owner. */
export function domainPolicyEvent(value: unknown): DomainPolicyEvent {
  if (!validate(value)) throw new Error('INVALID_EVENT');
  const event = value as DomainPolicyEvent;

  if (
    event.type !== 'policy.changed' ||
    !['identity', 'groups', 'location', 'media', 'calls'].includes(event.source) ||
    event.subject !== event.data.policyId ||
    event.requestId.length > 200 ||
    Buffer.byteLength(JSON.stringify(value)) > 16_384
  ) {
    throw new Error('INVALID_EVENT');
  }

  return event;
}

/** Validate the existing envelope and session-scoped meaning without returning private payloads in errors. */
export function revocationEvent(value: unknown): RevocationEvent {
  if (!validate(value)) throw new Error('INVALID_EVENT');
  const event = value as RevocationEvent;

  if (
    event.type !== 'account.revoked' ||
    event.source !== 'identity' ||
    event.subject !== event.data.userId ||
    event.requestId.length > 200 ||
    Buffer.byteLength(JSON.stringify(value)) > 16_384
  ) {
    throw new Error('INVALID_EVENT');
  }

  return event;
}

/** Check the shared envelope and that the event is about one member. */
export function becameAdultEvent(value: unknown): BecameAdultEvent {
  validateEventEnvelope(value);
  const event = value as BecameAdultEvent;

  if (
    event.type !== 'member.became_adult' ||
    event.source !== 'identity' ||
    event.subject !== event.data.userId ||
    event.requestId.length > 200
  ) {
    throw new Error('INVALID_EVENT');
  }

  return event;
}

/** Validate the safe Location arrival handoff contract. */
export function locationArrivalEvent(value: unknown): LocationArrivalEvent {
  if (!validate(value)) throw new Error('INVALID_EVENT');
  const event = value as LocationArrivalEvent;

  if (
    event.type !== 'location.arrival' ||
    event.source !== 'location' ||
    event.subject !== event.data.alertId ||
    event.requestId.length > 200 ||
    Buffer.byteLength(JSON.stringify(value)) > 16_384
  ) {
    throw new Error('INVALID_EVENT');
  }

  return event;
}
export interface PaymentReminderEvent {
  id: string;
  type: 'expense.reminder_requested';
  version: 1;
  source: 'expenses';
  occurredAt: string;
  subject: string;
  requestId: string;
  data: { groupId: string; reminderId: string; senderId: string; recipientId: string };
}

/** Check the shared envelope and reminder-specific identity. */
export function paymentReminderEvent(value: unknown): PaymentReminderEvent {
  validateEventEnvelope(value);
  const event = value as PaymentReminderEvent;
  if (
    event.type !== 'expense.reminder_requested' || event.source !== 'expenses' ||
    event.subject !== event.data.reminderId ||
    event.data.senderId === event.data.recipientId || event.requestId.length > 200
  ) throw new Error('INVALID_EVENT');
  return event;
}
