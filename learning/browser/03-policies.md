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

Next [Run the apps](../../packages/browser/README.md)
