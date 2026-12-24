# 00 · Read the language before the tasks

[Task index](README.md) | [Next · Nandha](01-nandha.md)

## TypeScript describes values

```ts
const email: string = 'nandha@example.test';
const member = { email };
const expanded = { email: email };
```

`const` declares a binding that cannot be reassigned. `: string` tells TypeScript the expected value type. `{ email }` is object shorthand, equivalent to `{ email: email }`. Types disappear when JavaScript is emitted; validate HTTP input on the server too.

`type` gives a name to a shape or union. `interface` describes an object contract. `value?: string` permits a missing value. `A | B` means either allowed type. `import type` imports compile-time information without loading a runtime value. `readonly` prevents assignment through that typed reference; it does not validate input or freeze an external database row.

## Functions, promises and order

```ts
await api('/auth/otp/request', 'POST', { email });
setStep('code');
```

This is the request/transition sequence in [Shell.tsx](../../packages/browser/Shell.tsx). A promise represents work that finishes later. `await` waits for success before moving to the next statement; failure throws. Only after the server accepts the OTP request does React show the code step. `async` functions return promises. `try/catch/finally` separates work, failures and cleanup.

An arrow such as `value => value + 1` is a function receiving value and returning value + 1. The longer equivalent is `function increment(value) { return value + 1; }`. Passing a function as an argument lets another component decide when to run it.

`?.` reads only when the receiver exists. `??` uses a fallback only for null/undefined. `...object` spreads properties into a new object; it does not grant permission to trust them. `condition ? a : b` chooses one result. `!` after a value tells TypeScript you believe it exists; it performs no runtime check.

## React describes screens

A component is a function returning JSX, such as `<Inbox />`. Props are its inputs. `useState` retains values across renders. Its setter schedules a render; it does not immediately rewrite a local variable. `useEffect` runs work tied to component lifetime or dependency changes. Its returned function cleans up listeners, timers or requests. A dependency array lists the values that require restarting that work.

A React key identifies a component instance. A user/session key prevents the next account from inheriting the previous account's state. Hiding a section does not unmount it; the workspace explicitly unmounts map and album pages to stop protected background work.

## Fastify receives requests

Route registration happens at server startup. A route handler runs later for a matching method/path. `request.params` contains path values, `query` contains URL query values, and `body` contains parsed content. A schema validates the shape; authorization checks who may perform the action.

The relevant lifecycle is onRequest → parsing → validation → preHandler → handler. Media authenticates in onRequest because its upload permission check also runs before parsing. Otherwise that check would run before the verified principal existed. `reply.code(201).send(value)` produces a created response; 401 means authentication failed, 403 means permission denied, and 409 means a conflict requiring review/reload.

## PostgreSQL and service boundaries

A pool reuses database connections. A transaction makes a set of changes commit together or roll back. `$1` is a SQL parameter filled from a separate values array; never construct SQL by inserting user text. `FOR UPDATE` locks selected rows until the transaction ends. An idempotency key identifies a retried logical operation so a retry does not charge quota or create another mutation.

An outbox stores outgoing work in the same transaction as the business change. A consumer receipt records that an event has already been applied. Together they tolerate delivery more than once. gRPC is the private request/response transport between services; the gateway handles public HTTP/WebSocket routing. TLS encrypts and authenticates the server; mutual TLS also authenticates a client certificate. Application policy must still authorize the workload and member.

Before each lesson, say which lines are language syntax, which are framework behavior, and which are CircleUp business rules. Then trace one concrete input to its response and stored changes.
