# Gateway learning guides

Read the existing [gateway setup and learning guide](../../gateway/README.md) and [DevOps handoff](../../gateway/DEVOPS.md).

Future numbered lessons here should trace client requests through APISIX to a service and explain route matching, ports, HTTPS, workload mTLS and development fixtures. Include configuration examples, expected denial behavior and certificate troubleshooting. This index does not assert that staging deployment has been verified.

The [gateway generator](../../scripts/gateway/setup.mjs) reads operation paths
and methods from [OpenAPI](../../docs%20v2/openapi.json). Identity policy
history and rollback receive separate routes to their respective owners;
Identity also exposes its authorized resolution endpoint.
The owner still checks the admin token and scope. The opt-in
`tests/a06-gateway.test.ts` exercises these routes through local APISIX.

Groups/Location/Identity policy acceptance runs in A06. Media policy
history/rollback, conditional snapshots, real photo APIs and Notifications run
through the six-owner gateway in `tests/release-member-integration.test.ts`.
These verify implemented Stage A routes. Unimplemented future services and
production infrastructure are not counted as working merely because OpenAPI
has a path for them.

CU-050 adds Expenses on port 8108 to the inventory, composition and local
launcher. Read [Expenses service wiring](../expenses/02-service-wiring.md)
for migration, authentication and currency integration requirements. Its
create/list implementation does not establish acceptance of balances,
settlement or policy routes that already exist in the API contract.

