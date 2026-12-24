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

## Checking a real write

The inbox originally used intercepted responses. A local cross-branch check
also inspected PostgreSQL after the browser received a rotated token.

```ts
await api('/notifications/' + encodeURIComponent(id) + '/read','PUT');
```

The browser waits for the server response before changing the label.
For a seeded item, check the 204 response, the article text and the stored
is_read flag separately. A label alone cannot prove persistence.
For policy changes, reload the owner version and inspect the matching audit
row. A local demo account proves nothing about live MFA or admin scope.

## Connected gateway acceptance

`pnpm integration:verify` now runs actual Identity/Groups/Media/Notifications APIs through an isolated APISIX gateway and a real browser. It verifies one login across My circles, Memories and Notifications, rather than intercepted responses. The cross-service case also verifies scoped Media MFA/policy activation, processing/download and denial after logout. See [the verification record](../tasks/05-integration.md) for provider fixtures and unverified device/production behavior.
