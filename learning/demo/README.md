# Demo preparation handbook

This handbook gets a beginner ready to present CircleUp and answer "what does this line do?" on 28 December 2026. **This folder is all you need to read.** Every link from it goes to another page here or to real project code.

| Read in order | You will be able to explain |
| --- | --- |
| [1. Big picture](01-big-picture.md) | What each service does and how one request travels |
| [2. Reading the code](02-reading-the-code.md) | The TypeScript, Fastify and SQL syntax seen in every file |
| [3. Security](03-security.md) | OTP, JWT, cookies, refresh tokens, TLS, mTLS and admin MFA |
| [4. gRPC and events](04-grpc-and-events.md) | Protos, service calls, outbox, streams and WebSockets |
| [5. Features](05-features.md) | Groups, location, photos, expenses, events and calls |
| [6. Question practice](06-questions.md) | Quick answers, tested by yourself or a teammate |
| [7. Code tour](07-code-tour.md) | Which file and line to open for each topic; use it beside parts 1 to 5 |
| [8. Line by line](08-line-by-line.md) | The main call, login and gRPC code, explained line by line |
| [9. Terms](09-terms.md) | Look up any word you do not know |
| [10. Demo script](10-demo-script.md) | Who shows what, what to click and what to do if it fails |
| [11. Two-presenter rehearsal](11-rehearsal-two-presenters.md) | The same demo split between Pavi and Niviya |

## How to answer "what does this line do?"

Say three things, in this order:

1. **Input:** what value arrives here.
2. **Action:** what the line does with it.
3. **Reason:** what would go wrong without it.

Example, for `{ deadline: Date.now() + 1500 }`:

> "This is a gRPC call to the Calls service. The deadline stops waiting after 1.5 seconds. Without it, a stuck Calls service would leave the user's request hanging."

If you do not know the line, say what the function does and trace it: "I'm not sure about this exact line. The function checks membership, so let me follow it." Guessing is worse than tracing.

Some code excerpts are shortened or use different line breaks. The linked file always has the exact code.

## Study plan

| Day | Study | Finish line |
| --- | --- | --- |
| 24 Dec | Parts 1 and 2, code tour 1, line by line A | Draw the system from memory and trace one request |
| 25 Dec | Part 3, code tours 2 and 3, line by line C | Explain JWT, refresh tokens and mTLS without notes |
| 26 Dec | Parts 4 and 5, code tours 4 to 9, line by line B and D | Explain your own feature line by line, and the others in one minute each |
| 27 Dec | Part 6 and two rehearsals | Answer random questions with the code open |
| 28 Dec | Restart the local app, then demo | Certificates are fresh and all links open |

For each lesson: read one section, open the linked file, cover the explanation and explain the code aloud. If you get stuck, that section is not finished.

## Demo machine

```powershell
pnpm local:up     # wait for LOCAL_APP_READY
pnpm local:down
```

| Link | Purpose |
| --- | --- |
| http://localhost:5175 | Local dashboard |
| http://localhost:5173 | Member web app |
| http://localhost:5174 | Admin web app |

Local certificates last one day, so restart the app on the morning of the demo.

## Be honest about

- Local mode uses demo accounts, a local mailbox for their codes, and photos saved on disk instead of S3-compatible storage.
- Real sign-in emails go out only when a [Brevo key is set](../notifications/08-brevo-email.md#real-emails-on-the-demo-computer). Addresses ending `@example.test` always use the local mailbox.
- CircleUp sends no invitation emails. The owner shares the invitation link.
- Expenses and Media publish `expense.created`, `settlement.confirmed` and `photo.ready`, but in the demo code no service turns them into inbox notices.
- Events has web and mobile screens; its settings are on the admin site. Admins can also set call limits and remove reported photos.
- The [demo script](10-demo-script.md) has not been hand-tested yet. Do not say it has.
