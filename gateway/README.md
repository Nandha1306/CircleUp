# Learning the CircleUp development gateway

This guide explains the implementation in this folder and scripts/gateway. Start in the repository root. Node, the pinned pnpm version, Docker Desktop's Linux engine and OpenSSL are required.

## Follow one request

```text
Browser at localhost:5173
  → GET /v1/groups on the Vite development server
  → Vite HTTPS proxy at https://localhost:18443/v1/groups
  → Docker port mapping to APISIX container port 9443
  → APISIX route selects the Groups upstream
  → HTTPS with mutual TLS to groups:8102/v1/groups
  → Groups checks the user, membership and applicable rules
  → response travels back through APISIX and Vite
```

An upstream is the backend destination selected by a route. Docker Compose supplies the private DNS name groups. The gateway is the single published API entry point. The clients keep using /v1 paths when switching from mocked responses to actual service handlers.

There are two TLS connections. The Vite server trusts the gateway's localhost certificate. APISIX then verifies the selected service's certificate and presents its own client certificate to that service. User authorization is an additional application decision made by the service.

## What each file does

| File | Responsibility |
| --- | --- |
| [setup.mjs](../scripts/gateway/setup.mjs) | Generates development certificates, reads OpenAPI and writes the routes, upstream pools and test override file. |
| [config.yaml](config.yaml) | Controls APISIX listeners, named path parameters, standalone mode, trusted CA, request-size bound and upstream certificate verification. |
| [compose.yaml](compose.yaml) | Builds the six API containers, attaches the private network and mounts each certificate directory read-only. Publishes the gateway on host loopback. |
| [fixture.Dockerfile](fixture.Dockerfile) and [fixture.mjs](../scripts/gateway/fixture.mjs) | Build a synthetic HTTPS backend for transport tests. It echoes the selected service and received request information. |
| [test.mjs](../scripts/gateway/test.mjs) | Calls the gateway over HTTPS, checks the backend chosen for each REST operation and exercises WebSocket forwarding. |
| [Web Vite config](../apps/web/vite.config.ts) and [admin Vite config](../apps/admin/vite.config.ts) | Select the mock endpoint by default or a trusted HTTPS gateway endpoint in gateway mode. |
| [Gateway workflow](../.github/workflows/gateway.yml) | Creates fresh test certificates on the runner, starts the transport stack, runs assertions, captures failure logs and cleans up. |

## Read the setup script from top to bottom

**Service inventory.** packages/service-inventory.json maps six service names to explicit private ports. Port 8103 is retired. The generator looks up each operation by port instead of list position. Update the inventory, contract and Compose entry together when adding a service. Unknown Stage A ports fail generation.

**run function.** This helper executes OpenSSL with an argument array. Arguments go directly to the executable. On Windows, the script defaults to Git for Windows' OpenSSL path and places its directory on PATH. Set OPENSSL_BIN if your installation is elsewhere.

**certificate function.** For a named identity, the helper reuses an existing leaf certificate only after checking its CA chain and at least one day of remaining validity. Otherwise it creates a private key, builds a certificate signing request and signs it with the development CA for 30 days. The extensions file declares its DNS names and permitted TLS role.

**Root CA block.** The certificate authority signs the local leaf certificates. Its lifetime is 90 days. Its private signing key stays in the host output directory and is excluded from service mounts.

**Certificate roles.** The edge certificate covers localhost and 127.0.0.1 for server authentication. The gateway certificate has the clientAuth role, which lets APISIX authenticate to a backend. Each service certificate has the serverAuth role and a subject alternative name matching its Compose DNS name.

**Route loop.** The generator reads docs v2/openapi.json and includes operations whose upstream ports belong to Stage A. It converts a contract path such as /groups/{groupId} to the APISIX path /v1/groups/:groupId. It also copies the HTTP method and operation ID. The router is configured for named parameters, so the selected route can match actual group IDs.

**Upstream block.** Every pool currently has one HTTPS destination, such as groups:8102. A pool can later hold several replicas. pass_host uses the node name so the upstream hostname can be used for SNI and certificate checking. Connection and response deadlines bound waiting, and retries are zero so mutation retry policy stays with the application.

**Global rules block.** Request IDs help correlate requests. The initial local rate setting is 100 requests per second with a burst allowance of 100 per remote address, rejecting excess with 429. Caller-supplied X-User-Id, X-User-Roles and X-Organization-Id are removed. The original bearer token is forwarded for the owning service to verify. The response receives a nosniff header. These settings are development defaults for later measurement.

**Output blocks.** The generated apisix.yaml contains routes, upstreams, plugins and the edge certificate. JSON syntax is used inside this YAML file, followed by the required #END marker. The file includes private key material and stays under ignored .tmp/gateway. A separate test-compose.json changes the backend builds to the test fixture while retaining the network and TLS mounts.

## Understand the certificate files

| Generated location | Meaning |
| --- | --- |
| .tmp/gateway/ca | Development root certificate and its private signing key. |
| .tmp/gateway/edge | Gateway server key and certificate, embedded in the generated APISIX configuration. |
| .tmp/gateway/gateway | Gateway client key, certificate and CA certificate for upstream connections. |
| .tmp/gateway/groups and the other service folders | Individual server key, certificate and trusted CA mounted at /run/tls. |

A public certificate carries an identity and public key. The matching private key proves possession. The CA signature establishes trust. A SAN names the server the client expects. Mutual TLS adds a client certificate so the server can verify the caller as well.

The generated parent directory uses restrictive POSIX permissions. Leaf keys are readable inside read-only mounts by the non-root Node container user, even when host and container user IDs differ. Windows access also depends on Windows ACLs. These are workstation development credentials. Production secret provisioning and rotation require their own deployment controls.

## How the containers connect

The host port mapping 127.0.0.1:18443:9443 exposes gateway TLS on this computer. API service ports have no host mappings. Within the Compose network, APISIX reaches each backend by name. The network itself supplies connectivity and DNS, while mTLS and application checks supply additional trust boundaries.

The base APISIX configuration enables verification explicitly using proxy_ssl_verify and the local trusted CA. Merely choosing an HTTPS upstream would not establish the intended certificate verification policy. Named-path routing is also selected explicitly for the generated parameter syntax.

The gateway's admin and control APIs are disabled. Its HTTP listener stays on container loopback. The request body limit is 12 MiB, which allows a 10 MB image through the gateway. Media must still enforce its own file-size and quota policy.

Compose depends_on starts the service containers before the gateway container. It does not guarantee that their application dependencies are ready. The test runner retries the edge connection during startup. Real service readiness should include dependencies when those integrations are implemented.

## Run the real service stack

Run from the repository root with Node, pnpm, Docker Desktop's Linux engine and OpenSSL. Windows defaults to Git for Windows' OpenSSL. Override OPENSSL_BIN for another installation.

1. Run `pnpm gateway:setup`. This creates a development CA, localhost certificate, gateway client certificate and one server certificate per service under ignored .tmp/gateway. It also generates all Stage A routes from OpenAPI. Run it again after contract changes. Expired certificates cause a failure. Stop the stack and remove the generated folder to create a fresh development CA when rotation is needed.
2. Run `pnpm gateway:up`. This builds and starts the six real API starters and APISIX. They keep their certificate checks enabled. Feature owners implement the handlers behind these routes. A business request returning 404 is expected until its service implements that handler.
3. Run `pnpm web --mode gateway` or `pnpm admin --mode gateway`. The Vite development proxy trusts this project's generated CA and forwards /v1 and WebSocket requests to APISIX. Default mode continues to use the mock API.
4. Check `https://localhost:18443/v1/groups` with an HTTPS client that trusts .tmp/gateway/ca/cert.pem. Use the CA explicitly, for example `curl --cacert .tmp/gateway/ca/cert.pem https://localhost:18443/v1/groups`.
5. Stop with `pnpm gateway:down`.

The host port 18443 maps to gateway TLS port 9443 and binds to loopback. Services use private Compose DNS names and have no published host ports. The generated upstream configuration presents the gateway client certificate and verifies service TLS. Admin and control APIs are disabled. Gateway plugins provide request IDs, an initial local rate limit, a body-size bound and removal of caller-supplied identity headers. Session and resource authorization belong to the service handlers. Raw API paths keep their /v1 prefix.

Certificates and the route file containing certificate keys are local files outside Git. Each workstation generates its own CA. DevOps must provision and rotate production credentials and confirm certificate identities, origin policy, rate limits and operational monitoring. Mobile device access needs a deliberate reachable development endpoint and trusted development CA. The loopback endpoint is suitable for the local web proxy.

## Transport integration test

This test uses six isolated test backends to verify routing, TLS, header handling and WebSocket transport before business handlers exist. It replaces the real backends in this Compose project, so stop a running real stack first.

```sh
pnpm gateway:setup
docker compose -f gateway/compose.yaml -f .tmp/gateway/test-compose.json up -d --build
pnpm gateway:test
docker compose -f gateway/compose.yaml -f .tmp/gateway/test-compose.json down
```

Afterward run gateway:up to restore real service containers. Test fixtures echo only synthetic test requests and must stay inside this local integration setup. They validate transport, while feature tests separately verify sessions, policies, permissions, persistence and provider behavior.

The standalone gateway uses file configuration to avoid an additional configuration database during local development. See [APISIX deployment modes](https://apisix.apache.org/docs/apisix/deployment-modes/) and [upstream TLS verification](https://apisix.apache.org/docs/apisix/FAQ/).

## What the test proves

The test helper call sends HTTPS requests using the generated CA. For the 36 Stage A REST operations, it checks the echoed backend name, original URL, upload byte count for PUT requests, removal of synthetic identity headers, forwarding of the synthetic bearer token and a response request ID.

It checks that unknown, admin and private health paths have no public route. It also requires an HTTPS client without the development trust root to reject the edge. Finally, it opens a TLS socket, sends an HTTP WebSocket upgrade and checks for a 101 response and a known text frame from the fixture.

The fixture uses Node HTTPS with requestCert and rejectUnauthorized enabled. Its upgrade handler computes the standard WebSocket accept value and writes one small server frame. Its role is to exercise the transport path before actual business handlers are complete. Session validation, membership authorization, upload processing, sustained socket behavior, backpressure and upstream certificate rejection need additional feature or transport coverage.

## Choose the development mode

| Mode | Command | Behavior |
| --- | --- | --- |
| Client mock | pnpm mock, then pnpm web | Vite forwards /v1 to the existing stateless JSON example server on 17880. |
| Real service integration | pnpm gateway:up, then pnpm web --mode gateway | Vite forwards to APISIX, which routes to each actual service starter. |
| Gateway transport test | Compose base plus generated test override, then pnpm gateway:test | APISIX forwards to the synthetic TLS backends so assertions can inspect transport behavior. |

The browser uses relative paths in both client modes. The Vite proxy makes them same-origin from the browser's perspective. Its HTTPS agent trusts the generated CA for the outgoing gateway connection. Switching mode requires restarting Vite.

## Debug a failure

| Symptom | What to inspect |
| --- | --- |
| Setup cannot find OpenSSL | Check the Git for Windows installation or set OPENSSL_BIN to the executable path. |
| Setup reports expiry or issuer failure | Stop the local stack, rotate the generated development credentials and regenerate routes. Existing CA and leaf files must belong to the same trust chain. |
| Gateway image download stalls | Check Docker Desktop and Docker Hub connectivity. A build or transport test requires the image download to complete. |
| Client rejects the gateway certificate | Use localhost and configure the generated CA explicitly. Confirm the clock and certificate validity. |
| APISIX returns 502 | Inspect gateway and backend logs, backend readiness, DNS, the certificate SAN and the client certificate mounted into APISIX. |
| A business endpoint returns 404 | Check the contract method/path and whether its actual service handler exists. Private probe routes are deliberately absent from the public route table. |
| A change to the route file appears ignored | Rerun gateway:setup and confirm the generated file mount and final #END marker. Restart the stack if changing base APISIX settings or certificate mounts. |
| Transport tests hit business handlers | Stop the real stack and start the base Compose file together with the test override before running gateway:test. |

Inspect logs with docker compose -f gateway/compose.yaml logs gateway groups. Use the same Compose file combination as the running test stack when inspecting fixture logs.

## Explain it in a project review

- The contract supplies the route map, and Compose supplies private backend names.
- The edge terminates client TLS and establishes a separate mutually authenticated connection to a service.
- The gateway handles transport policy. The owning service decides whether the user may perform the business operation.
- WebSocket transport has an upgrade phase and a long-lived connection phase. Realtime still owns ticket and subscription checks.
- Standalone configuration keeps the local setup small and versionable. Generated secrets stay outside Git.
- DevOps receives route definitions, workload trust requirements and verification steps, then supplies the production environment and operational controls.

## Verification status

The six-service inventory generated 42 Stage A routes, including the WebSocket
upgrade. Local APISIX passed 41 REST route assertions, upload byte forwarding,
identity-header removal, private/retired route exclusion, edge trust rejection,
backend mTLS rejection without a client certificate and WebSocket delivery.
pnpm check and the PR metadata validator tests passed. The synthetic suite tests
the transport independently of application features. See [the DevOps handoff](DEVOPS.md)
for environment work, remaining business integration and rollback responsibilities.
All six real application images also built and booted, with their expected
unimplemented-route responses verified through APISIX over mTLS.
