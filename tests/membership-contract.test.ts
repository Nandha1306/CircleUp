import { readFileSync } from 'node:fs';
import protobuf from 'protobufjs';
import { expect, it } from 'vitest';

const previousMembershipSchema = `
syntax = "proto3";
package circleup.internal.v1;
message Membership {
  enum Role {
    ROLE_UNSPECIFIED = 0;
    ROLE_MEMBER = 1;
    ROLE_OWNER = 2;
  }
  bool active = 1;
  Role role = 2;
  uint64 revision = 3;
  bool group_features_available = 4;
  string region = 5;
  optional string organization_id = 6;
}
`;

it('keeps Membership wire-compatible while adding currency at field 7', () => {
  const currentRoot = protobuf.parse(readFileSync('docs v2/internal.proto', 'utf8')).root;
  const previousRoot = protobuf.parse(previousMembershipSchema).root;
  const current = currentRoot.lookupType('circleup.internal.v1.Membership');
  const previous = previousRoot.lookupType('circleup.internal.v1.Membership');
  const currency = current.fields.currency;

  expect(currency).toBeDefined();
  expect(currency.id).toBe(7);
  expect(currency.type).toBe('string');

  const newWire = current.encode(current.create({
    active: true,
    role: 2,
    revision: '42',
    groupFeaturesAvailable: true,
    region: 'IN',
    organizationId: 'org-1',
    currency: 'EUR',
  })).finish();
  const previousDecoded = previous.toObject(previous.decode(newWire), { longs: String });
  expect(previousDecoded).toMatchObject({
    active: true,
    role: 2,
    revision: '42',
    groupFeaturesAvailable: true,
    region: 'IN',
    organizationId: 'org-1',
  });
  expect(Object.hasOwn(previousDecoded, 'currency')).toBe(false);
  expect(current.toObject(current.decode(newWire), { longs: String }).currency).toBe('EUR');

  const oldWire = previous.encode(previous.create({
    active: true,
    role: 1,
    revision: '9',
    groupFeaturesAvailable: false,
    region: 'CA',
  })).finish();
  const decodedCurrent = current.toObject(current.decode(oldWire), { longs: String, defaults: true });
  expect(decodedCurrent).toMatchObject({ active: true, role: 1, revision: '9', region: 'CA' });
  expect(decodedCurrent.currency).toBe('');
});
