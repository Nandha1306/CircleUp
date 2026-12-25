# 04. Group event announcements

Previous [03. Inbox clients](03-inbox-clients.md) / Next [Personal test](../../services/events/README.md#cu-059-personal-check)

## What happens when you press Send?

On the event screen, **Notify everyone** asks for confirmation. Cancel sends
nothing. **Send notification** sends only the notify action and a unique key.
If the reply is lost, **Try again** reuses that key. The server remembers it
and returns the saved answer instead of creating a second request.

HTTP 202 means the request is saved. An outbox is a table of work waiting
to be published. By storing the request and its outbox row in one transaction,
Events can recover if Valkey is offline. A worker forwards the saved message.
The recipient can check the actual result under **Notifications → Refresh inbox**.

The sender sees **Members notified. Your request is queued. Delivery is not
confirmed.** This acknowledges the saved request. Only other eligible members
receive inbox rows. All senders and all events in one group share five new
requests per rolling minute. The sixth returns HTTP 429. A retry with the
same key after acceptance is free.

Before CU-059, delivery handled individual invitations and OTPs. Now the
[Events outbox](../../services/events/src/outbox.ts) publishes one request to
`events.events`. The [Notifications consumer](../../services/notifications/src/announcements.ts)
uses the existing validator and a separate Valkey consumer group. Each group
has its own progress, so processing an announcement cannot acknowledge an OTP.

```ts
const members = await currentMembers(groupId);
```

The function arrives as a parameter. Its TypeScript return type
`Promise<string[]>` means it will eventually supply a list of user IDs.
`await` pauses this operation until Groups answers. The local launcher uses
the existing member-only roster with an authenticated demo session. No
credentials or recipient list travel in the announcement. Groups now implements
[`ListEligibleGroupMembers`](../groups/09-eligible-member-list-rpc.md), which
returns paginated active member IDs only when the group is enabled and meets
its effective minimum-size policy. A disabled or forming group returns an
empty page. The RPC allowlist must contain only the configured Events and
Notifications client-certificate fingerprints.

The production consumer is not yet wired to this RPC: its `currentMembers`
dependency and production certificate/configuration still need integration.
The local launcher continues to use the existing member-only HTTP roster
fixture; it does not call the new RPC. A failed production lookup leaves the
announcement entry pending.

```sql
INSERT INTO announcement_receipts(envelope_id,group_id,event_id,occurrence_id)
VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING group_id
```

The dollar numbers stand for bound parameters. The [unique constraints](../../services/notifications/migrations/003_announcements.sql)
let only one delivery return a group. The inbox insert joins that result to
distinct current members. Events sets the announcement envelope's UUID
`subject` from the authenticated sender. The group remains in `data.groupId`.
If Ana sends, Ben is eligible and Cam muted the group, only Ben receives a row.
Older local messages with a group as subject cannot identify their sender.
The worker records their IDs in PostgreSQL quarantine before acknowledging them
without creating inbox items. An inactive member is absent from the
roster. Email and push settings apply to those channels. This path only writes
the inbox. Eligibility is a snapshot when Groups answers.

If a write fails, PostgreSQL rolls back the receipt and every inbox row
together. Valkey keeps the unacknowledged entry. After 60 seconds another
poll can reclaim it. If only the acknowledgement failed, the prior receipt
makes the next attempt a no-op. Try running the personal test and explaining
why a second click with a fresh key creates another occurrence.

## When a queued request takes too long

An HTTP 202 means Events saved the request. The inbox worker still needs
permission to read the current circle roster. The demo worker signs in at
startup. Its 15-minute access token needs renewing 30 seconds before expiry.
That renewal must use the same trusted local connection as sign-in, even
after startup finishes. A quick test with a fresh token can miss this bug.

If the roster cannot be read, the worker leaves the message pending. Check
the Valkey pending count and the Notifications receipt before sending again.
One successful receipt can create several inbox rows, one per eligible
recipient. A second deliberate send creates its own receipt.
