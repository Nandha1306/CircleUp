# 6. Question practice

Previous: [Features](05-features.md) · [Index](README.md) · Next: [Code tour](07-code-tour.md)

Answer aloud before opening each answer. Mark the ones you miss and repeat them the next day.

## Architecture

<details><summary>Why did you use microservices?</summary>
Clear ownership and isolated failures: if Calls is down, Expenses still works. The cost is more parts to run and network calls that can fail.
</details>

<details><summary>What does the gateway do?</summary>
It is the single entry point. APISIX ends the browser's HTTPS connection, picks a service from the path and opens a new mTLS connection to it. It does not decide what a user may do; each service checks that.
</details>

<details><summary>How do services share data without sharing a database?</summary>
They ask through gRPC when an answer is needed now, or publish an event when something has happened.
</details>

<details><summary>What happens if Groups goes down?</summary>
Requests that need a membership check return 503. We never assume access. People already in a call stay in it, and a user can still stop sharing location if their login can be checked.
</details>

<details><summary>What is the biggest weakness of this design?</summary>
Most requests depend on Identity and Groups. Caching their answers would be faster, but logout and member removal would then take longer to apply.
</details>

## Security

<details><summary>Is a JWT encrypted?</summary>
No. Anyone holding it can read it. It is signed, so it cannot be changed without detection. That is why date of birth is not inside.
</details>

<details><summary>Someone changes <code>sub</code> to another user's ID. What happens?</summary>
The signature no longer matches the payload, so <code>jwtVerify</code> fails and they get 401. They cannot make a new signature without Identity's private key.
</details>

<details><summary>What if an access token is stolen?</summary>
It works until it expires, 15 minutes by default, or until that session is revoked. Services check the session with Identity on each member request, so logout stops it.
</details>

<details><summary>What if a refresh token is stolen?</summary>
It works once. When the thief and the real user have both used it, the second use is detected and the whole login is revoked.
</details>

<details><summary>Why HMAC for OTP instead of a normal hash?</summary>
There are only one million codes. With a normal hash, someone who has the database could try them all. HMAC also needs a secret that is not in the database.
</details>

<details><summary>TLS or mTLS: what is the difference?</summary>
In TLS only the server proves who it is. In mTLS the client does too. We use mTLS between services.
</details>

<details><summary>If mTLS already checks the caller, why check the fingerprint?</summary>
All services have certificates from the same CA. mTLS proves "one of our services". The fingerprint proves "exactly Events".
</details>

<details><summary>If you have mTLS, why do you still need a JWT?</summary>
mTLS identifies the service. The JWT identifies the user.
</details>

<details><summary>How do you prevent SQL injection?</summary>
Values are sent as parameters (<code>$1</code>), separate from the SQL text, so they cannot become commands.
</details>

<details><summary>401 or 403?</summary>
401: we do not know who you are. 403: we know, but you are not allowed.
</details>

## gRPC and events

<details><summary>What does <code>= 1</code> mean in a proto?</summary>
It is the field number used in the binary message, not a value. It must never change.
</details>

<details><summary>Why gRPC instead of REST between services?</summary>
Small binary messages, HTTP/2, a strict shared contract and built-in deadlines. The public API stays REST because browsers cannot call gRPC directly.
</details>

<details><summary>What if a service crashes after saving but before publishing the event?</summary>
The event was saved in the outbox table in the same transaction. The worker publishes it after the restart.
</details>

<details><summary>What if the same event arrives twice?</summary>
The consumer stores each event ID with a unique rule. The second insert does nothing, so the work is skipped.
</details>

<details><summary>Do you use NATS or Kafka?</summary>
No, Valkey Streams. We already use Valkey, and it gives us consumer groups, acknowledgement and recovery. Kafka would suit much higher volume.
</details>

<details><summary>Why not send the JWT when opening the WebSocket?</summary>
A browser cannot set that header on a WebSocket, and a URL can end up in logs. We exchange the JWT for a one-time ticket that lasts at most 30 seconds.
</details>

## Database

<details><summary>Two people take the last seat together. What happens?</summary>
<code>SELECT ... FOR UPDATE</code> locks the group. The second person waits, sees it is full and gets 409.
</details>

<details><summary>The user presses "Add expense" twice. What happens?</summary>
A retry with the same idempotency key returns the first result. If the two presses use different keys, they are two expenses, so the screen must also prevent a double press.
</details>

<details><summary>Why BigInt for money?</summary>
Decimals such as 0.1 are not exact in JavaScript. We store whole paise.
</details>

<details><summary>Why a cursor instead of page numbers?</summary>
New rows shift page numbers, so items repeat or go missing. A cursor continues from the last item seen.
</details>

## Features

<details><summary>Does your server carry the video?</summary>
No. LiveKit does. Our Calls service decides who may join and issues a 60-second token for one room.
</details>

<details><summary>Can someone keep using a call after being removed from the group?</summary>
The sweeper checks every 5 seconds and removes them from the room.
</details>

<details><summary>How do you split ₹100 between three people?</summary>
3334, 3333 and 3333 paise. The leftover paisa goes to a fixed person, so the total is always exact.
</details>

<details><summary>Does the app transfer money?</summary>
No. It records a payment, and the receiver confirms it.
</details>

<details><summary>How do you remove GPS data from photos?</summary>
The worker decodes the photo and writes a new WebP file without the original metadata.
</details>

<details><summary>Why must a group have three members?</summary>
It is the default policy, called <code>groupMin</code>. An admin can change it without a code change.
</details>

## Hard questions

<details><summary>Did you use AI?</summary>
Answer truthfully. For example: "Yes, we used AI to help write code. We tested it, and I can explain how it works." Then offer to open a file.
</details>

<details><summary>How did you test it?</summary>
Unit and database tests run with Vitest, and acceptance scripts drive the running app. Show <code>pnpm test</code> and the results you actually have.
</details>

<details><summary>What would you improve?</summary>
Choose real points: finish the missing screens, generate types from the proto, load-test the system, and use a short cache for session and membership checks.
</details>

## Open-the-code drill

A teammate opens a random line in one of these files. Explain input, action and reason.

1. [tokens.ts](../../services/identity/src/sessions/tokens.ts)
2. [requests.ts](../../packages/member-auth/requests.ts)
3. [control.ts](../../services/calls/src/control.ts)
4. [livekit.ts](../../services/calls/src/livekit.ts)
5. [producer.ts](../../packages/events/producer.ts)
6. [split.ts](../../services/expenses/src/split.ts)
7. [joining.ts](../../services/groups/src/joining.ts)
8. [socket.ts](../../services/realtime/src/socket.ts)
