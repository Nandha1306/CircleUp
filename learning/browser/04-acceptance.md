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
