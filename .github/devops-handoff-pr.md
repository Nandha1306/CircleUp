## Summary

Prepare the Stage A gateway and repository for one DevOps member. Remove the
central Rules runtime and preserve the remaining service ports with an explicit
inventory. Generate APISIX routes from the revised contract, require gateway
transport checks in CI and document deployment, secrets, monitoring and recovery.

## Story and acceptance evidence

Story: Maintenance: Align the runtime with service-owned policies and prepare the DevOps handoff.

Six Stage A services remain registered. Local APISIX verified 41 REST operations,
upload forwarding, identity-header stripping, private route exclusion, edge TLS,
backend rejection without a client certificate and a real WebSocket upgrade.
This evidence covers the transport boundary. Domain business handlers and storage
are still tracked application work.

## Changes for consumers

Port 8103 and the Rules service are retired. The other private ports retain their
existing numbers. Admin policy routes now target each owning service. Regenerate
clients from docs v2/openapi.json and use the revised protobuf and Valkey schemas.
The local frontend proxy supports verified HTTPS gateway mode alongside fixtures.
Updated deadline documents and tracker are included, with previous plans archived.

## Validation

Author ran pnpm check, PR metadata validator tests, certificate/route generation,
Compose configuration validation and the live gateway transport suite. All six
application Docker images built and booted behind APISIX; requests reached their
Fastify handlers over mTLS. The 41-route transport suite passed with synthetic
HTTPS backends. No product UI behavior is claimed complete
by these checks. Peer review and hosted CI results remain to be recorded.

## Risks and follow-up

The DevOps member must provision staging, production trust, secrets, databases,
Valkey, private object storage, deployment, alerts and tested backups. Feature
owners must supply business endpoints, migrations, dependency readiness and
provider/device evidence. The local development CA and fixture stack are for
workstation tests. Stage B's 4 January 2027 date remains provisional pending
confirmation of the supplied year.

## Review

Reviewer: @Pavitra03-stud

- [x] Acceptance evidence recorded
- [x] Local pnpm check passed
- [ ] CI results reviewed
- [x] Secrets and personal data excluded from evidence
