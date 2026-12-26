# Stage A application starters

Each service directory contains its package, Dockerfile, src/server.ts entry
point and src/routes.ts registration hook. Add domain handlers, migrations and
business policies inside the owning service. Use the contract in docs v2 before
connecting a peer.

| Folder | API port | Owner |
| --- | --- | --- |
| identity | 8101 | Nandha |
| groups | 8102 | Pavi |
| realtime | 8104 | Nandha |
| location | 8105 | Pavi |
| media | 8106 | Mohan |
| notifications | 8107 | Niviya |
| calls | 8109 | Nandha |
| admin | 8111 | Niviya |

packages/service-inventory.json is the shared port map. The removed central
policy service leaves a deliberate gap at 8103. Identity, Groups, Location and
Media own the separate policy endpoints in OpenAPI. Immediate peer decisions
use the remaining protobuf services. gRPC listeners still require implementation.

Run pnpm dev identity for a loopback development process. In Docker, the shared
server requires /run/tls/key.pem, cert.pem and ca.pem and verifies the caller's
client certificate. Production mode rejects the local plaintext override.
Read packages/README.md and gateway/DEVOPS.md for transport and handoff details.

Every starter exposes /healthz and /readyz. Readiness currently reports process
availability. Add database/provider checks when implementing the feature. A
public gateway request to an unimplemented feature returns 404 until its handler
is registered. Run pnpm check and the gateway fixture suite to verify this
foundation. Domain authorization, policy behavior and feature tests remain with
the owner.
