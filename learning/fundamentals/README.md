# Language and framework starting points

## The pieces in this project

| Term | Meaning in CircleUp |
| --- | --- |
| JavaScript | The language executed by the Node.js runtime. |
| TypeScript | JavaScript with type checks that help catch mistakes before execution. Types do not automatically validate HTTP input at runtime. |
| Node.js | Runs server-side JavaScript and project commands. The project targets Node 24. |
| Fastify | Receives HTTP requests, matches routes and sends responses. |
| Route | A method and path such as POST /v1/auth/otp/request, connected to a handler function. |
| Handler | The function that processes a matched request. |
| Promise | A value representing work that may finish later or fail. |
| async/await | Syntax for working with promises; errors still need handling. |
| PostgreSQL | Stores persistent records such as memberships and reservations. |
| Migration | A versioned change to database structure. |
| Fixture | Controlled sample data or a substitute provider used for development/testing. |
| Contract | The agreed request, response or event format used between components. |
| Test | Executable evidence checking a particular behavior. |
| CI | Automated checks run on the hosted repository. |

## Small TypeScript example

```ts
// Describe the shape checked by TypeScript; this does not validate incoming JSON.
type CodeRequest = { email: string };

// Return a promise because sending a message may involve asynchronous work.
async function requestCode(input: CodeRequest): Promise<void> {
  // The real implementation must validate input and call its delivery adapter.
  console.log(input.email);
}
```

This is a syntax example, not the implemented OTP flow. Later service lessons must explain the actual code, runtime validation, delivery and failure behavior.

## Exercise

Explain the difference between a TypeScript type and runtime validation. Then find the current Identity route registration file and identify which handlers are implemented versus still planned.

