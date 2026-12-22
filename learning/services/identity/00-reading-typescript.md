# 00 · How to read our TypeScript code

Start of course · [Course index](README.md) · [Next: Whole flow and changes](01-flow-and-changes.md)

**Study goal:** Recognize syntax before following business rules. For each excerpt, connect the syntax to its purpose, inputs, outputs, state changes and failure behavior.


You do not need to understand the whole service at once. For each function, ask: What goes in? What steps happen? What comes out? Does it change anything stored in memory?

## JavaScript, TypeScript, Node and Fastify

| Name | Job in this project |
| --- | --- |
| JavaScript | Executes operations such as reading a value, calling a function and choosing an if branch. |
| TypeScript | Adds checks describing which values functions expect. These checks happen before execution; they do not automatically validate HTTP input. |
| Node.js | Runs our server code and provides built-in tools such as crypto. |
| Fastify | Receives an HTTP request, selects a route function and sends an HTTP response. |
| Our feature modules | Apply project rules, such as rejecting an expired code. These rules are not supplied by Fastify. |

Our OTP and fake-mailbox modules are ordinary TypeScript. They do not register routes themselves: routes.ts already connects them to Fastify through the coordinator and registration service.

## Read a function signature

```ts
read(recipient: string): OtpEmail[] {
  // The actual implementation is in otp-delivery.ts.
}
```

This is a signature illustration, not a complete runnable method. Read it aloud: “read receives a recipient that must be text, then returns a list of OtpEmail objects.” The first colon describes the input. The colon after the parentheses describes the returned value. [] means a list, called an array.

The braces contain the steps. return sends a value back to the caller and exits that function. A function inside a class is also called a method.

## Variables and objects

```ts
const email = 'ana@example.org';
const message = { recipient: email, code: '012345', expiresAt: 1_300_000 };
```

const creates a variable whose binding cannot be reassigned. email refers to text; message refers to an object with named fields. message.code reads its code field. An OTP is text so '012345' keeps its leading zero. 1_300_000 means the number 1300000; underscores improve readability.

An interface such as OtpEmail describes an object's required shape. It does not create, save or send the object. It is a TypeScript check, not a database table.

## Classes and instances

```ts
const mailbox = new FakeOtpMailbox();
```

A class defines related stored values and methods. new creates one instance of that class and runs its constructor, the setup method. mailbox refers to this particular instance. Another new FakeOtpMailbox() has a separate list of captured messages.

Inside a method, this.messages means “the messages belonging to this instance.” private tells TypeScript that outside code should not access that field directly. It does not encrypt the field or protect it from someone controlling the process.

## Constructor shorthand expanded

The coordinator's actual constructor uses this shorthand:

```ts
constructor(
  private readonly otp: OtpIssuer,
  private readonly delivery: OtpDelivery,
) {}
```

It receives two objects and remembers them. OtpIssuer is a named interface requiring an issue method returning either an immediate result or a Promise, supporting memory and PostgreSQL-backed flows. It replaces the previous longer inline type without changing behavior. The coordinator has no need to know how verify works. readonly prevents replacing these field references through normal TypeScript assignment.

Here is the same idea written more explicitly for learning, not a proposed source rewrite:

```ts
class RequestEmailOtp {
  private readonly otp: OtpIssuer;
  private readonly delivery: OtpDelivery;

  constructor(otp: OtpIssuer, delivery: OtpDelivery) {
    this.otp = otp;
    this.delivery = delivery;
  }
}
```

Passing these objects in is called dependency injection. In plain language: “Give this class the tools it needs.” It makes it possible to give the same coordinator a fake mailbox now and a real delivery implementation later.

## Imports: where names come from

```ts
import type { OtpDelivery } from './otp-delivery.js';
```

The relative path starts from the current file's folder. import type brings in a TypeScript description used for checking, not an object at runtime. The .js extension matches the project's emitted-JavaScript import convention even though the source file is .ts. A normal import, such as importing FakeOtpMailbox, brings in a runtime class or value.

## Async, Promise and await

```ts
const result = await coordinator.request(email);
```

request returns a Promise: an object representing work that may complete later or fail. await waits for that operation's result in this async flow. It does not freeze the whole server. An async function returns a Promise even when the fake adapter completes immediately.

Promise<void> means completion without a useful returned value. Sending may finish with no value; the coordinator then returns its own { sent: true }. try/catch handles rejection or an error thrown inside the protected block.

## Recognize common symbols

| Syntax | Read it as |
| --- | --- |
| settings?: OtpSettings | settings is optional. |
| value ?? fallback | Use fallback if value is null or undefined. |
| !value | The value is false-like, or negate a boolean. |
| a && b | Both conditions must hold. |
| a || b | At least one condition must hold. |
| value === 'test' | Compare without converting types. |
| { ...message } | Create an object by copying message's fields. |
| TypeA \| TypeB | The value can have either described type. |
| (message) => message.code | A short function that takes a message and returns its code. |

## Follow callback functions and generic types

These are actual lines from [service.ts](../../../services/identity/src/registration/service.ts):

```ts
return this.repository.transaction(key, async (transaction) => {
  const issued = this.otp.issue(key, await transaction.findChallenge(key));
  if (!issued.issued) return issued;
  await transaction.saveChallenge(key, issued.challenge);
  return { issued: true, code: issued.code, expiresAt: issued.expiresAt };
});
```

A callback is a function passed to another function. Here, `async (transaction) => { ... }` is the function passed to the repository. The repository starts a database transaction and calls this function with the available storage operations. The service does not call BEGIN itself.

Read the nested operation from inside out: await the database lookup; pass the returned challenge into `this.otp.issue`; store its decision in `issued`. The inner return sends a value to the repository. The outer return sends the repository's Promise to the service caller. The repository commits before its Promise resolves successfully.

The repository signature uses a generic type:

```ts
transaction<T>(email: string, work: (transaction: RegistrationTransaction) => Promise<T>): Promise<T>;
```

`<T>` is a placeholder for one type, not an actual value. In the request flow it represents the issuance result. In verification it represents a session response or undefined. It says: “Whatever type the callback produces, return that same type after the transaction.” It does not mean all possible types can be mixed without checks.

## Understand narrowing, optional values and object copies

In `if (!issued.issued) return issued`, the first `issued` is a variable; `.issued` is its boolean field. The return ends the failure branch. TypeScript can therefore recognize that the remaining code has the success shape, which includes `challenge` and `code`. This is called narrowing: reducing the possible types after checking a condition.

Actual verification code uses:

```ts
const failuresBefore = challenge?.failedAttempts;
const result = session({ ...account, emailVerified: true });
```

`challenge?.failedAttempts` means “read the count if a challenge exists, otherwise return undefined.” Undefined means absence; it is different from zero failures. `{ ...account, emailVerified: true }` creates a new object with account's fields and adds the verified flag. If account is `{ id: 'example-id', email: 'ana@example.org' }`, the result has those two fields plus `emailVerified: true`. This example ID is illustrative, not a database UUID.

Object shorthand `{ registration }` means `{ registration: registration }`. A ternary `condition ? a : b` means “choose a when true, otherwise b.” `secret!` in server.ts tells TypeScript to treat secret as present; it performs no runtime check. The earlier explicit guard is what actually rejects a missing secret.

`implements RegistrationOperations` asks TypeScript to check a class against an interface. `extends OtpIssuer` in an interface includes that other interface's members. Neither statement creates a database connection or adds runtime validation.

## Reading a test

```ts
expect(await request.request('ana@example.org')).toEqual({ sent: true });
```

The variable request contains our coordinator; its method is also named request. The dot selects that method. await gets the completed result. expect passes the result into the test assertion. toEqual checks whether it has the expected contents. A passing test supports this specific behavior, not the whole signup system.

Before moving on, explain why a second mailbox instance has an empty inbox, what an interface does, and why await is needed before checking a delivery result. Then read [lesson 04](04-fake-mailbox-delivery.md) for the actual source excerpts and a concrete request trace.


---

Start of course · [Course index](README.md) · [Next: Whole flow and changes](01-flow-and-changes.md)
