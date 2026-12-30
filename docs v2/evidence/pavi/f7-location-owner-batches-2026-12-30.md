# F7: bounded Location owner checks — 30 December 2026

Branch/worktree: `fix/pavi-location-owner-batches`,
`.worktrees/pavi-location-owner-batches`. Base release:
`03bbf674a87ddc6caa3ac8bcaad70cb439486fd2` (N1 PR #163 merged).
This optional fix began only after mandatory implementation/local regressions
and green hosted CI for P1/F6, F4, P2, F5, P3 and P5.

## Requirement and implementation

The official `docs v2/remaining-work/pavi.md` F7 identifies sequential snapshot
membership checks inside a transaction as the large-circle bottleneck.
`services/location/src/owner-checks.ts`, `checkLocationOwners`, bounds concurrent
per-owner dependency checks to eight. Seventeen owners use three waves instead
of seventeen sequential waits. This is a scheduling property, not a measured
browser-map latency or a new bulk RPC contract.

`routes.ts` retains the existing Groups membership and Identity class consent
checks, revocation transaction, reader authorization and teacher visibility.
All checks must succeed before the handler can return a snapshot. Revocations
still execute sequentially through the existing transaction client. A result map
also replaces repeated linear owner lookups over the same owner IDs. No schema,
migration, external dependency, launcher, client UI or service contract changes.
No Teacher Tracking functionality is introduced.

## Actual verification

- `location-owner-checks.test.ts`: **3/3 PASS**. Seventeen deferred synthetic
  owners, maximum eight concurrent checks, slow-peer barrier, result association,
  no partial results/next batch after dependency failure, empty-input no-op.
- `location.test.ts`: **1/1 PASS**, actual PostgreSQL and Groups mTLS. Existing
  consent/order/stop/expiry/policy/arrival-revocation assertions retained. Added
  17 synthetic location owners: a removed owner's share and pin disappear across
  the batch boundary; the share is stopped and its pin deleted.
- Focused lint and `pnpm typecheck` (root and mobile) **PASS**.

Node v24.24.0 and pnpm 10.28.2; offline frozen install reused 893 packages with
zero downloads. Only synthetic UUIDs and coordinates (0, 0). Database fixture:
`circleup-pavi-f7-20261230-db`, ID `6b32bbea0942`, owner label
`circleup.owner=pavi-f7-20261230`, Docker-assigned loopback port 49253,
`pavi_location_batch_test_20261230`; RAM-backed, no persistent volumes. The test
created/dropped a random schema and temporary local test TLS material.

Cleanup verified exact full ID, name, label and absence of persistent/external
mounts, removed only this newly created fixture, and confirmed all eight original
containers remain running. No volume operations or environment restart.

## Limitations and review

No real-device/browser performance acceptance, production load benchmark, real
coordinates, migration or deployment. The existing transaction still covers the
checks/read/revocations; moving checks outside it would need separate consistency
review. The limit is per request, not a global service limit. Current consent and
authorization remain mandatory even when dependencies are slow or unavailable.

Local ignored lesson: `learning/location/README.md` and
`01-snapshot-owner-batches.md`, including exact code, syntax, flow and modification
questions. Hosted CI and independent Nandha review are required; do not merge.

