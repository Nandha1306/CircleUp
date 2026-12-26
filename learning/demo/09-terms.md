# 9. Terms

Previous: [Line by line](08-line-by-line.md) · [Index](README.md) · Next: [Demo script](10-demo-script.md)

Use this when a word is new. If asked "what is X?", say the meaning and then the project example.

| Term | Simple meaning | In CircleUp |
| --- | --- | --- |
| Access token | Short-lived proof of login | The 15-minute JWT |
| ACK | "I finished this message" | `XACK` in Valkey Streams |
| API | A set of requests a program accepts | `/v1/groups/...` |
| Atomic | Happens fully or not at all | `GETDEL` for tickets |
| Audience | Who a token is meant for | `aud` in the JWT |
| Authentication | Who are you? | OTP and JWT |
| Authorization | What may you do? | Membership and role checks |
| CA | An authority that signs certificates | Our local CA |
| Callback | A function to run later | `(error, result) => ...` |
| Certificate | A signed ID card for a server or service | `cert.pem` |
| CI | Automatic checks on each change | GitHub Actions |
| Claim | One field inside a JWT | `sub`, `exp` |
| Connection pool | Open database connections that are reused | `new pg.Pool(...)` |
| Container | An app packed with what it needs to run | PostgreSQL, Valkey, LiveKit and APISIX run in Docker |
| CORS | Browser rule on which websites may call an API | Only our web address is allowed |
| CSRF | Another site making your browser send a request | Blocked with `sameSite` and an Origin check |
| Cursor | A bookmark in a list | Next page of expenses |
| Deadline | The time to stop waiting | 1200 or 1500 ms on gRPC calls |
| Dead letter | A place for messages that keep failing | `identity.events.dead-letter` |
| Dependency injection | Passing in what a class needs | A fake LiveKit in tests |
| Endpoint | One address in an API | `POST .../calls` |
| Fail closed | When unsure, refuse | Groups is down, so 503 |
| Fingerprint | A hash that identifies something | Certificate check |
| Gateway | The front door to all services | APISIX |
| Hash | A one-way fingerprint of data | SHA-256 of refresh tokens |
| Heartbeat | A regular "I am alive" message | Every 10 seconds on the socket |
| HMAC | A hash that needs a secret key | Stored OTP codes |
| Hook | Code that runs around each request | The JWT check |
| Idempotent | Doing it twice has the same result as once | `Idempotency-Key` |
| Index | Helps the database find rows; can enforce uniqueness | One live call per group |
| JWT | A signed text token with user details | Access token |
| Lease | A lock that ends by itself | 60 seconds in the outbox |
| Migration | A script that changes the database structure | `001_calls.sql` |
| mTLS | TLS where both sides show certificates | Between services |
| Mutation | A request that changes data | Adding an expense |
| Outbox | A table of events waiting to be published | `call_event_outbox` |
| Payload | The main content of a message | The JWT's middle part |
| Policy | A rule that admins can change | `groupMin` |
| Private / public key | A pair: one signs, the other checks | ES256 |
| Protobuf | A compact format and contract language | `internal.proto` |
| Race condition | A bug that depends on who is faster | The last seat in a group |
| Refresh token | Used to get a new access token | Works once; login lasts up to 30 days |
| Rollback | Undo everything in a transaction | `ROLLBACK` |
| Route | A path and the code that handles it | `app.post(...)` |
| RPC | Calling a function on another machine | `CheckMembership` |
| Session | One login on one device | `sid` |
| SFU | A server that forwards media between people | LiveKit |
| Signature | Proof of who made data and that it is unchanged | The JWT's last part |
| SQL injection | User input running as SQL | Prevented with `$1` |
| State | The data a screen is drawn from | `busy`, `phase`, `call` |
| Stream | An ordered list of messages | `identity.events` |
| Sweeper | A repeating clean-up job | Ends dead calls |
| TLS | Encryption for network traffic | HTTPS |
| TOTP | A code that changes every 30 seconds | Admin login |
| Transaction | Several changes saved as one | `BEGIN ... COMMIT` |
| TTL | How long something is kept | Tickets, at most 30 seconds |
| Unary | One request, one reply | All our gRPC calls |
| Upsert | Insert, or update if it exists | RSVP answers |
| UUID | A long random ID | Account and group IDs |
| Webhook | Another system calling us when something happens | LiveKit to Calls |
| WebRTC | Browser technology for live audio and video | Used by LiveKit |
| WebSocket | A connection that stays open both ways | Realtime service |
| XSS | Attacker's script running in our page | `httpOnly` cookies limit the damage |
