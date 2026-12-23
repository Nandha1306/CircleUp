# Gateway learning guides

Read the existing [gateway setup and learning guide](../../gateway/README.md) and [DevOps handoff](../../gateway/DEVOPS.md).

Future numbered lessons here should trace client requests through APISIX to a service and explain route matching, ports, HTTPS, workload mTLS and development fixtures. Include configuration examples, expected denial behavior and certificate troubleshooting. This index does not assert that staging deployment has been verified.

The [gateway generator](../../scripts/gateway/setup.mjs) reads operation paths
and methods from [OpenAPI](../../docs%20v2/openapi.json). Identity policy
history, rollback and resolution therefore receive separate routes to Identity.
The owner still checks the admin token and scope. The opt-in
`tests/a06-gateway.test.ts` exercises these routes through local APISIX.

