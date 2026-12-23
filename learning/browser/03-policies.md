# Scoped policies

Previous [Sessions](02-sessions.md)

Before loading, the editor has no policy defaults. After loading, each domain
has its own version and values. Changing the region clears the old data.

```ts
const query = new URLSearchParams({scopeType:scope});
if (scope !== 'global') query.set('scopeId',id);
```

A global request omits the ID. Check that a response for another region
never populates the view. Admin Groups retains state because it has no map polling.
Each owner panel has a distinct React `key`, so switching domains remounts its
editor and cannot retain another owner's draft, history or conditional cache.

## Writing a draft

Before the save, the loaded version is the optimistic concurrency guard.
After a failed save, keep the draft visible but prevent a blind retry.

```ts
if (save) block(true);
```

Reload to obtain the current version and reapply the change. A new request
gets its own idempotency key. Policy audit entries come from the corresponding owner's scoped history.
A successful PUT alone cannot prove an audit entry exists.

All four policy owners support conditional reads. The editor stores the ETag with the
response path and sends it through [the API helper](../../packages/browser/api.ts).
A 304 means the response did not change, so the helper returns the cached view.
The editor clears the cache after a successful save. The helper sends the
quoted expected version in If-Match for PUT requests.

Each owner's history shows the actor, reason and before/after values. Restoring
an entry requires a reason and creates a new version. See the
[cross-domain policy lesson](../shared/02-scoped-policy-and-client-flow.md) for
storage, migration and authorization details. History from migrated legacy
snapshots explicitly identifies unavailable previous values.

Next [Acceptance](04-acceptance.md)
