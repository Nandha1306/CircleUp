# Browser acceptance

Previous [Policies](03-policies.md)

Before a Groups save, switch tabs. Returning must preserve the reason.

```js
assert.equal(await editor.getByLabel('Reason').inputValue(),'Acceptance fixture');
```

After a simulated conflict, the button stays disabled until reload.
Interception checks the browser request shape and rendering. Repeat with
the owners before recording a live write or a durable audit row.

Next [Run the apps](../../packages/browser/README.md)

[Stage A regression matrix](../../tests/NI-STAGE-A.md)

## Comparing clients

Before testing a mobile session, compare its headers against the server guard.

```ts
if (client === 'mobile' && !origin && !hasCookies) return 'mobile';
```

After adding the mobile header, check refresh and logout on Android too.
A browser fixture cannot exercise this branch. See the [review notes](../../tests/NI-STAGE-A.md).
