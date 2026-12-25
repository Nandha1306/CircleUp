# 7. Code tour

Previous: [Question practice](06-questions.md) · [Index](README.md) · Next: [Line by line](08-line-by-line.md)

Open the files in order. Each row is one stop. At every stop, say the input, the action and the reason before moving on.

In VS Code, **Ctrl+click** a function name to jump to its code, **Alt+Left** to go back, and **Shift+F12** to see where it is used.

## Tour 1. One full request: starting a call

Do this tour first. It passes through most of the ideas in the project.

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [Calls.tsx](../../packages/calls-ui/Calls.tsx) | The button the user presses |
| 2 | [controller.ts:188](../../packages/calls-ui/controller.ts#L188) | `start` decides what to do and calls the API |
| 3 | [api.ts:31](../../packages/calls-ui/api.ts#L31) | The HTTP request: path, token and idempotency key |
| 4 | [local/gateway.ts:20](../../scripts/local/gateway.ts#L20-L36) | How each path is matched to a service |
| 5 | [requests.ts:79](../../packages/member-auth/requests.ts#L79-L113) | The hook that checks the JWT |
| 6 | [session-status.ts:52](../../packages/member-auth/session-status.ts#L52-L67) | Asks Identity if the login is still active |
| 7 | [calls/routes.ts:181](../../services/calls/src/routes.ts#L163-L202) | The route: check the input and the member, then start |
| 8 | [calls/membership.ts:49](../../services/calls/src/membership.ts#L48-L70) | gRPC client: asks Groups |
| 9 | [groups/membership.ts:18](../../services/groups/src/membership.ts#L17-L53) | gRPC server: Groups answers |
| 10 | [calls.ts:232](../../services/calls/src/calls.ts#L231-L304) | The transaction that creates the call |
| 11 | [livekit.ts:135](../../services/calls/src/livekit.ts#L134-L170) | Creates the room in LiveKit |

**Finish line:** describe all 11 stops in two minutes without the table.

## Tour 2. Login and JWT

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [SignIn.tsx](../../packages/member-ui/SignIn.tsx) | The email and code screen |
| 2 | [session.ts:85](../../packages/member-ui/session.ts#L85) | `request`, `verify` and `access` in the browser |
| 3 | [registration/service.ts:34](../../services/identity/src/registration/service.ts#L34) | The server issues and checks the code |
| 4 | [otp-rules.ts:103](../../services/identity/src/otp-rules.ts#L103-L189) | HMAC, expiry and wrong attempts |
| 5 | [sessions/service.ts:90](../../services/identity/src/sessions/service.ts#L89-L112) | A new session is created |
| 6 | [tokens.ts:53](../../services/identity/src/sessions/tokens.ts#L49-L77) | Every field placed in the JWT |
| 7 | [transport.ts:44](../../services/identity/src/sessions/transport.ts#L8-L82) | Cookies for web, JSON for mobile |
| 8 | [server.ts:47](../../packages/member-auth/server.ts#L46-L88) | Other services verify with the public key |
| 9 | [sessions/service.ts:115](../../services/identity/src/sessions/service.ts#L114-L156) | Refresh rotation and stolen-token detection |

Tests to read: [OTP](../../tests/identity-otp.test.ts), [tokens](../../tests/identity-session-tokens.test.ts).

## Tour 3. TLS and mTLS

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [certificates.ts](../../scripts/local/certificates.ts) | Creates the CA, then signs each certificate |
| 2 | [server/index.ts:43](../../packages/server/index.ts#L19-L53) | `requestCert` and `rejectUnauthorized` |
| 3 | [gateway/config.yaml](../../gateway/config.yaml) | `proxy_ssl_verify on` checks the service's certificate |
| 4 | [local/gateway.ts:36](../../scripts/local/gateway.ts#L30-L36) | `client_cert`: the gateway shows its own certificate |
| 5 | [control.ts:121](../../services/calls/src/control.ts#L120-L125) | The fingerprint check |
| 6 | [control.ts:152](../../services/calls/src/control.ts#L149-L156) | The final `true` requires a client certificate |

Test to read: [TLS](../../tests/a06-tls.test.ts).

## Tour 4. Proto and gRPC

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [internal.proto:73](../../docs%20v2/internal.proto#L73-L75) | The function definition |
| 2 | [internal.proto:112](../../docs%20v2/internal.proto#L112-L118) | The request message and field numbers |
| 3 | [events/routes.ts:137](../../services/events/src/routes.ts#L136-L161) | The route that needs the call |
| 4 | [events/calls.ts:24](../../services/events/src/calls.ts#L23-L87) | The client: certificates, then the request |
| 5 | [control.ts:127](../../services/calls/src/control.ts#L127-L147) | The server: check the caller, the input, then run |
| 6 | [control.ts:99](../../services/calls/src/control.ts#L98-L108) | Errors become gRPC status codes |

Tests to read: [client](../../tests/events-calls.test.ts), [server](../../tests/calls-control.test.ts).

## Tour 5. Outbox and streams: what happens at logout

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [sessions/service.ts:218](../../services/identity/src/sessions/service.ts#L217-L224) | Logout revokes the session in a transaction |
| 2 | [sessions/repository.ts:115](../../services/identity/src/sessions/repository.ts#L111-L125) | The `account.revoked` event is queued in that transaction |
| 3 | [publisher.ts](../../services/identity/src/events/publisher.ts) | A worker publishes it |
| 4 | [stream.ts:71](../../packages/events/stream.ts#L70-L136) | `XADD`, `XREADGROUP`, `XAUTOCLAIM` and `XACK` |
| 5 | [consumer.ts:26](../../services/realtime/src/events/consumer.ts#L25-L56) | Realtime reads it; 5 failures go to dead letter |
| 6 | [events/repository.ts:18](../../services/realtime/src/events/repository.ts#L17-L51) | The receipt stops duplicate work |
| 7 | [socket.ts:221](../../services/realtime/src/socket.ts#L220-L260) | The open socket is closed on the next check |

Also open [producer.ts:46](../../packages/events/producer.ts#L45-L66): the outbox worker shared by Groups, Location, Calls and Expenses.

## Tour 6. Realtime

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [realtime/routes.ts:86](../../services/realtime/src/routes.ts#L86-L103) | Swap the JWT for a ticket |
| 2 | [tickets.ts:147](../../services/realtime/src/tickets.ts#L146-L175) | Issue it, then use it once |
| 3 | [client.ts:129](../../packages/realtime-client/client.ts#L128-L182) | The app opens the socket and authenticates |
| 4 | [socket.ts:142](../../services/realtime/src/socket.ts#L141-L218) | The server authenticates, then checks each group |
| 5 | [replay.ts:238](../../services/realtime/src/replay.ts#L237-L270) | Missed messages, or a full reload |

## Tour 7. Locks and double clicks

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [joining.ts:27](../../services/groups/src/joining.ts#L26-L54) | A transaction and `FOR UPDATE` |
| 2 | [joining.ts:92](../../services/groups/src/joining.ts#L91-L120) | Count seats, then add the member |
| 3 | [calls.ts:105](../../services/calls/src/calls.ts#L104-L141) | The receipt that recognises a retry |
| 4 | [001_calls.sql](../../services/calls/migrations/001_calls.sql) | The database allows one live call per group |

## Tour 8. Calls in depth

| Stop | Open | Look for |
| --- | --- | --- |
| 1 | [calls.ts:319](../../services/calls/src/calls.ts#L318-L372) | Join: limits first, token last |
| 2 | [livekit.ts:190](../../services/calls/src/livekit.ts#L119-L132) | How the LiveKit token is signed |
| 3 | [web-room.ts](../../packages/calls-ui/web-room.ts) | The browser connects to LiveKit |
| 4 | [calls.ts:375](../../services/calls/src/calls.ts#L374-L448) | Decline, leave and end |
| 5 | [sweeper.ts:23](../../services/calls/src/sweeper.ts#L22-L104) | Cleaning up every 5 seconds |
| 6 | [webhooks.ts:48](../../services/calls/src/webhooks.ts#L47-L64) | Messages from LiveKit |
| 7 | [livekit.ts:76](../../services/calls/src/livekit.ts#L75-L113) | Checking that a webhook is real |

Test to read: [calls with the database](../../tests/calls-db.test.ts).

## Tour 9. The other features

| Feature | Open in this order | Test |
| --- | --- | --- |
| Expenses | [split.ts:117](../../services/expenses/src/split.ts#L117-L147) → [repository.ts:89](../../services/expenses/src/repository.ts#L89-L189) → [balances.ts:79](../../services/expenses/src/balances.ts#L79-L183) → [settlements.ts:299](../../services/expenses/src/settlements.ts#L299-L399) | [balances](../../tests/expense-balances.test.ts) |
| Photos | [reservations.ts:60](../../services/media/src/reservations.ts#L60-L180) → [uploads.ts:83](../../services/media/src/uploads.ts#L83-L223) → [image-consumer.ts:59](../../services/media/src/image-consumer.ts#L59-L146) → [image-processing.ts:19](../../services/media/src/image-processing.ts#L19-L78) | [upload](../../tests/media-upload.test.ts) |
| Location | [Location.tsx](../../packages/location-ui/Location.tsx) → [routes.ts:466](../../services/location/src/routes.ts#L466-L498) → [routes.ts:577](../../services/location/src/routes.ts#L577-L584) | [location](../../tests/location.test.ts) |
| Events | [routes.ts:95](../../services/events/src/routes.ts#L95-L168) → [repository.ts:77](../../services/events/src/repository.ts#L77-L170) | [event call routes](../../tests/events-call-routes.test.ts) |
| Groups | [Groups.tsx](../../packages/groups-ui/Groups.tsx) → [actions.ts:145](../../services/groups/src/actions.ts#L114-L231) → [actions.ts:234](../../services/groups/src/actions.ts#L234-L321) | [groups](../../tests/groups.test.ts) |
| Admin policies | [admin.ts:52](../../services/identity/src/admin.ts#L52-L132) → [005_scoped_policy.sql](../../services/groups/migrations/005_scoped_policy.sql) | [policies](../../tests/identity-policies-db.test.ts) |

## See it run

With the local app running, open the member app, press **F12**, choose **Network**, and start a call. Click the request and find its path, status and `Idempotency-Key` header. Then match it to Tour 1, stops 3 and 7.

Do not show a real token on the projector during the demo.
