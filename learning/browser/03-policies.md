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

## Writing a draft

Before the save, the loaded version is the optimistic concurrency guard.
After a failed save, keep the draft visible but prevent a blind retry.

```ts
if (save) block(true);
```

Reload to obtain the current version and reapply the change. A new request
gets its own idempotency key. Audit entries come from the shared feed.
A successful PUT alone cannot prove an audit entry exists.

Identity also supports conditional reads. The editor stores the ETag with the
response path and sends it through [the API helper](../../packages/browser/api.ts).
A 304 means the response did not change, so the helper returns the cached view.
The editor clears the cache after a successful save. The helper sends the
quoted expected version in If-Match for PUT requests.

Identity history shows the actor, reason and before/after values. Restoring
an entry requires a reason and creates a new version. See the
[Identity policy lesson](../services/identity/13-scoped-policy.md) for storage
and authorization details.

Next [Acceptance](04-acceptance.md)
