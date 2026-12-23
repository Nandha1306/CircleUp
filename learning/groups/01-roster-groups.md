# 01 · Create a group from an email roster

Previous: [Groups runtime](../../services/groups/README.md)
Next: [Stored currency in the membership RPC](02-membership-currency.md)

## Before and after

Before, the owner created a group and submitted invitations individually.
Now the owner pastes email addresses, previews normalized recipients and confirms
one request. Groups creates the group and invitations in one transaction.

## Input and preview

The shared UI accepts addresses separated by commas, spaces, semicolons or new
lines. It does not import CSV names, student identifiers or guardian links.

    const emails = value.trim().split(/[\s,;]+/).filter(Boolean).map(email => email.toLowerCase());

split separates entries, filter removes empty entries and map normalizes case
to match existing recipient handling. Duplicates are rejected after normalization.
Editing input clears the preview. The 100-entry and 30,000-character limits bound
processing; the group's current capacity may impose a smaller limit.

## One transaction

    await client.query('BEGIN');

A borrowed connection holds writes until COMMIT. A shared policy lock keeps
the capacity decision consistent with policy edits. The owner counts towards
max_size. A maximum of 20 therefore permits at most 19 roster recipients.

    await client.query(
      "INSERT INTO memberships(group_id,user_id,role) VALUES($1,$2,'owner')",
      [group.id, owner.id],
    );

SQL placeholders keep values separate from SQL syntax. Only the owner is enrolled.
Recipients must accept email-bound invitations and meet existing eligibility.
Tokens are random, only hashes are stored, and the response contains manual links.
The group event uses the existing helper on the same connection. Failure rolls
back the group, membership, invitations and event together.

## Source map

- packages/groups-ui/roster.ts validates input on client and server.
- packages/groups-ui/RosterForm.tsx renders preview and confirmation.
- services/groups/src/repositories/roster.repository.ts writes transactionally.
- services/groups/src/routes.ts validates HTTP input and uses the caller identity.
- docs v2/openapi.json documents the endpoint.

No migration is needed. Existing tables are reused. The response uses
Cache-Control: no-store because invitation links are sensitive.

## Limitations and remaining acceptance

This is the roster invitation foundation for APP-US-019. Teacher roles, school
authorization, student/guardian identity and consent criteria require agreement.
No recipients gain membership or location access merely by appearing in a roster.
Real notification delivery and physical-device acceptance remain separate work.

The endpoint does not replay responses for idempotency keys. If a response is
lost, inspect the group list before retrying. Links remain only in current UI
state, as with existing manual invitations. Changing account or unmounting the
screen clears them. Persistent delivery requires the Notifications handoff.

## Verify and change

    pnpm exec vitest run tests/group-roster.test.ts tests/group-roster-db.test.ts

Set GROUPS_TEST_URL to a disposable PostgreSQL database to enable the database
case. It creates and later drops a random schema. It checks owner-only enrollment,
policy capacity, duplicates, event insertion and rollback after a late failure.
Parser tests cover normalization, invalid addresses and processing limits.

Change labels in RosterForm.tsx. Change limits in roster.ts and HTTP/OpenAPI schemas
together. Exercise: explain why a roster does not grant membership or GPS access.

The roster-name input is labelled Roster title so existing Group name browser selectors remain unambiguous.
