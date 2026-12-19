# Shared service foundation

service-inventory.json maps the six Stage A APIs to stable private ports. Gateway
route generation, contract validation, the local launcher and probe tests read it.
Port 8103 is intentionally unused after retiring the central Rules runtime.

server/index.ts constructs the Fastify process, private probes, graceful shutdown
and mTLS server. Service folders register their own handlers through register.
Development mode binds plaintext to loopback only. Production mode requires the
workload certificate, key and CA at /run/tls and verifies client certificates.

Run pnpm dev groups for a loopback starter or build the service Dockerfile from
the root for the TLS runtime. pnpm check verifies the inventory against OpenAPI,
validates the event/protobuf contracts, tests probes and builds the clients.
Run the gateway transport suite described in gateway/README.md to test routing.

When adding a service, update this inventory, OpenAPI, Compose and the CI image
matrix together. Keep persistence, domain policies and migrations inside their
owning feature. The current processes provide probes and handler entry points.
Readiness must gain real dependency checks as those features are implemented.
