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

Next [Run the apps](../../packages/browser/README.md)
