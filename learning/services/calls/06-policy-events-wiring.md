# 06. Policy, events and local wiring

Previous: [Sweeper](05-sweeper-and-ending.md) · [Index](README.md) · Next: [Tests](07-tests-limits-interview.md)

## Policy

`GET` and `PUT /v1/admin/policies/calls`, plus `/history` and `/rollback`, the same pattern as
[Groups](../../shared/02-scoped-policy-and-client-flow.md). The most specific
scope wins: organization, then region, then global.

| Value | Default | Allowed |
| --- | --- | --- |
| `enabled` | true | true/false |
| `callMaxParticipants` | 8 | 1–100 |
| `callMaxSeconds` | 3600 | 1–86400 |

### The admin page

In the admin app, **Calls** edits these three values. It is the same `Editor`
component the other services use
([Editor.tsx](../../../apps/admin/features/policies/Editor.tsx)), added in
[src.tsx](../../../apps/admin/src.tsx):

```tsx
Calls: <Editor key="calls" domain="calls" />,
```

`domain="calls"` is a **prop** (an input to a component). The editor adds it to
`/admin/policies/` to build the address, then draws one field per value in the
server's answer: a checkbox for true/false, a number box otherwise. `key` tells
React that this editor is separate from the others, so unsaved edits do not mix.

```tsx
{view && <section>
```

`&&` means "show the section only if the part before it is true". `view` is empty
until a policy is loaded, so the history buttons appear after **Load policy**.
Before 27 December 2026 this line also hid them for Expenses, Events and Calls,
which had no history route yet.

The number boxes check only "1 or more". A value above the maximum is refused by
the server when you save; press **Reload and discard edits** and try again.

To try it: choose scope `global`, **Load policy**, set people to 2, give a reason
and **Save policy**. A call started after that refuses a third person. A call
already running keeps the limit it started with. One-to-one calls always allow 2.

### Saving a change

`save` handles both a normal save and a restore (`rollback` is true). `requested`
holds the new values, or `{ restore: 'v4' }`:

```ts
    return transaction(pool, async db => {
      // One policy edit at a time, so two edits of the same version cannot both win.
      await db.query(`SELECT pg_advisory_xact_lock(hashtext('calls:scoped-policy'))`);
      const prior = (await db.query(
        'SELECT hash,response FROM call_policy_receipts WHERE actor=$1 AND key=$2',
        [actor, key],
      )).rows[0];

      if (prior) {
        if (prior.hash !== hash) return fail(409, 'IDEMPOTENCY_CONFLICT');
        return prior.response;
      }

      const before = (await db.query('SELECT * FROM call_effective_policy($1,$2)', [
        scope.type === 'region' ? scope.id : null,
        scope.type === 'organization' ? scope.id : null,
      ])).rows[0];

      if ('v' + before.revision !== body.expectedVersion) {
        return fail(conditional ? 412 : 409, 'STALE_VERSION');
      }

      let values: CallPolicy;

      if ('restore' in requested) {
        const old = (
          await db.query(
            'SELECT after_values FROM call_scoped_history WHERE scope=$1 AND revision=$2',
            [keyOf(scope), requested.restore.slice(1)],
          )
        ).rows[0];

        if (!old) return fail(404, 'POLICY_VERSION_NOT_FOUND');

        // The limits may have become stricter since this version was saved.
        values = policyValues(old.after_values.values);
      } else {
        values = requested;
      }

      const revision = (await db.query(`SELECT nextval('call_policy_revision_seq') AS revision`)).rows[0].revision;
      const previous = { scope, version: 'v' + before.revision, values: before.settings };
      const response = { scope, version: 'v' + revision, values };
      const saved = await db.query(
        `INSERT INTO call_scoped_policy(scope,revision,settings) VALUES($1,$2,$3)
         ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision,settings=excluded.settings RETURNING id`,
        [keyOf(scope), revision, values],
      );
      await db.query(
        `INSERT INTO call_scoped_history(scope,revision,actor_id,reason,before_values,after_values)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [keyOf(scope), revision, actor, body.reason, previous, response],
      );
      await db.query('INSERT INTO call_policy_receipts VALUES($1,$2,$3,$4)', [actor, key, hash, response]);
      const id = randomUUID();
      await db.query('INSERT INTO call_event_outbox(id,payload) VALUES($1,$2)', [
        id,
        {
          id,
          type: 'policy.changed',
          version: 1,
          source: 'calls',
          occurredAt: new Date().toISOString(),
          subject: saved.rows[0].id,
          requestId: request.id,
          data: { policyId: saved.rows[0].id, scope, revision: Number(revision) },
        },
      ]);

      return response;
    });
  }
```

`expectedVersion` is **optimistic concurrency**: "apply my change only if nobody
changed it since I read it". A stale version gets 409 (or 412 with `If-Match`).
Policy, history, receipt and event are saved in one transaction. Disabling calls blocks
new starts; it does not end or block joining a call already running.

### History and restore

Migration 002 has recorded every admin change since the start, so no new table
was needed; only the two routes were missing.

Example. India had 8 people, an admin set 4 (`v5`), then another set 6 (`v6`).

1. `GET .../calls/history?scopeType=region&scopeId=IN` returns v6, then v5, each
   with who, when, why, and the values before and after. A page has at most 100
   entries. `nextCursor` is present when there are more; send it as `before`.
2. `POST .../calls/rollback` with `version: "v5"` and `expectedVersion: "v6"`
   saves 4 people again as **v7**. v5 and v6 stay in the list.

`requested.restore.slice(1)` turns `"v5"` into `"5"`. `policyValues` is the check
that a normal save uses. If the highest allowed number were lowered to 3 one day,
restoring v5 would answer 400 instead of bringing back a forbidden value.

The scope check runs before anything is read. An admin for India gets 403 for the
global history and for every other region. A version from another scope is a 404.

Limit: the starting values (`v1`) are not a change, so they have no entry. To go
back to them, read the "before" values of the oldest entry and save them.

### Totals for the dashboard

The `calls` permission also opens `GET /v1/admin/totals/calls`: calls started since
00:00 UTC and calls active now. See [the dashboard lesson](../admin/03-dashboard.md).

## Events and the outbox

```ts
/** Save a call event in the same transaction as the change that caused it. */
async function queueEvent(
  db: PoolClient,
  type: 'call.ringing' | 'call.changed' | 'call.ended',
  call: CallRow,
  requestId: string,
): Promise<void> {
  const event = {
    id: randomUUID(),
    type,
    version: 1,
    source: 'calls',
    occurredAt: new Date().toISOString(),
    subject: call.id,
    requestId,
    data: { groupId: call.group_id, callId: call.id },
  };

  groupInvalidation(event);
  await db.query('INSERT INTO call_event_outbox(id,payload) VALUES($1,$2)', [event.id, event]);
}
```

The **outbox** pattern: save the event in the same database transaction as the
change, then a separate publisher sends it to the Valkey stream `calls.events`.
You never get a change without its event, or an event for a rolled-back change.

Realtime turns `call.ringing`, `call.changed` and `call.ended` into `snapshot.changed`, meaning
"ask the API again". So the socket protocol did not change. The client then calls
`GET /calls/active`.

## Local stack

`pnpm local:up` now also starts LiveKit
([compose.yaml](../../../scripts/local/compose.yaml),
[livekit.yaml](../../../scripts/local/livekit.yaml)) on `127.0.0.1` ports 7880
(signaling), 7881 (TCP media) and 7882 (UDP media), creates `circleup_calls`, and
generates a new LiveKit key and secret for each run. An already-running stack
gets this only after you stop it and start it again.

Test suites that share [providers.ts](../../../scripts/local/providers.ts) enable
Calls only when `CALLS_TEST_URL` and the `LIVEKIT_*` variables are set.

To run the service alone: copy
[config.example.env](../../../services/calls/config.example.env) to
`.env.calls.local`, then `pnpm calls:migrate`, `pnpm calls:serve`,
`pnpm calls:publish`. It also needs Groups reachable on gRPC.

Previous: [Sweeper](05-sweeper-and-ending.md) · [Index](README.md) · Next: [Tests](07-tests-limits-interview.md)
