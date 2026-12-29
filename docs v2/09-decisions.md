# Decisions

For team members and demo reviewers: the main choices, why, and what they cost. See also the [architecture](03-architecture.md) and the [approved demo decisions](team-tasks/approved-demo-decisions.md). Where no record states a reason, the "Why" column is our reading of the code.

| Choice | Why | Cost | Evidence |
| --- | --- | --- | --- |
| One service per feature, each with its own database and policies | Owners work separately; one feature cannot read another's tables | Many processes to run; some rules need a call to another service | [services](../services/README.md) |
| APISIX gateway in front, TLS again to each service | One public entry; common headers and rate limit | Certificates to manage | [gateway](../gateway/README.md) |
| Each service verifies the login token itself and asks Identity if the session is still active | A logged-out or suspended session stops at once | Every member request depends on Identity; if it is down, requests fail (503) | [requests](../packages/member-auth/requests.ts), [session-status](../packages/member-auth/session-status.ts) |
| Private calls between services use gRPC with client certificates | Only named workloads may ask | More setup; a certificate fingerprint allowlist per method | [contract](internal.proto) |
| Events go through an outbox table and Valkey streams | A change and its event are saved together; retries do not lose events | Delivery is delayed and can repeat, so consumers must deduplicate | [schema](valkey-events.schema.json), [producer](../packages/events/producer.ts) |
| Sign in with an emailed one-time code, no password | No passwords to store or leak | Depends on email delivery | [identity](../services/identity/README.md) |
| Under-18s wait until a parent approves | Consent before any circle access | Two people must act, and the default ages block teens until an admin changes them | [guardians](../services/identity/src/guardians/rules.ts) |
| Retry keys on writes | A repeated tap or request is not applied twice | Extra receipt tables | [expenses](../services/expenses/src/repository.ts) |
| LiveKit for calls | Ready-made audio and video rooms | One more server; needs network ports open | [calls](../services/calls/README.md) |
| Photos are re-encoded to WebP by a worker | Removes location and camera metadata and unsafe file content | Upload shows only after processing | [image-processing](../services/media/src/image-processing.ts) |
| Photos stored privately, served through the API | Every view rechecks membership | All image traffic passes the service | [media](../services/media/README.md) |
| Money is recorded, never moved | No payment provider or card data | Members pay outside the app | [settlements](../services/expenses/src/settlements.ts) |
| Chat lives in the Groups service, text only | Groups already knows members, owners and blocks; no new service to run | Groups carries more load; move chat out if it slows circles down | [messages](../services/groups/src/messages.ts) |
| Live signals say "something changed", and the app loads the data again | Private content never enters the replay store | One extra request per change | [group](../packages/events/group.ts) |
| Poll ties have no winner | Nobody can pick a result | A new poll is needed | [decisions](team-tasks/approved-demo-decisions.md) |
| Web and Android share API clients and logic packages | Less duplicate code | Screens still differ; iOS not tested | [packages](../packages/README.md) |
| Build everything first, then deploy all services together | A new live signal or event needs every service on the same version | Deployed behaviour is still not verified | [staging](12-staging.md) |
