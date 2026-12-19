# Development and verification tools

start.ts launches a selected service from the shared inventory in loopback-only
development mode. Run pnpm dev followed by the service name. Invalid names fail
before importing a service.

mock.mjs serves documented JSON examples on 17880 for client development.
Use mockStatus with a documented error code to exercise denial states. It is
stateless and supplies neither binary media nor authenticated socket behavior.

contracts.mjs validates OpenAPI, stage-specific upstream registration, Valkey
examples and protobuf references. It rejects the retired Rules service contract
or an unrecognized Stage A upstream. Run pnpm contracts after editing contracts.

gateway/setup.mjs generates private development trust, explicit upstream ports
and routes from OpenAPI. gateway/test.mjs exercises HTTPS forwarding, WebSocket
upgrade and certificate rejection against the synthetic fixture. See
gateway/README.md in the repository root for prerequisites, commands and failures.

ci/pr-metadata.mjs validates PR titles and six description sections; its test
cases cover empty templates, placeholders and required review fields. Read
.github/PR_GUIDE.md before opening a PR. On push/manual runs with no PR selected,
the metadata check only verifies its own cases.

Change the shared inventory, the owning service and Compose/CI entries together
when adding a runtime. Generated private keys stay under ignored .tmp/gateway.
The local fixture tests establish transport behavior. Deployment requires the
separate environment and feature checks in gateway/DEVOPS.md.
