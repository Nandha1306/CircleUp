# 10 · School expense context

Previous: [Eligible-member RPC](09-eligible-member-list-rpc.md) · [Index](README.md) · Next: [Blocking a person](11-blocking-a-person.md) · [Teacher splits](../expenses/11-teacher-splits.md)

## Before and after

Classes already showed joined roster entries. Expenses can now ask Groups for the current joined student IDs and names through a private RPC. Groups owns the group and invitation tables.

## Follow the request

In [internal.proto](../../docs%20v2/internal.proto), `optional` lets the caller distinguish an explicit denial from a missing answer.

```proto
message SchoolExpenseContext {
  optional bool authorized = 1;
  repeated SchoolExpenseStudent students = 2;
}
```

The handler in [membership.ts](../../services/groups/src/membership.ts) checks the peer certificate fingerprint against `GROUPS_SCHOOL_EXPENSE_CLIENT_FINGERPRINTS` before calling the resolver. An empty list denies access. Configure comma-separated SHA-256 certificate fingerprints in colon-separated hexadecimal form. The server requires mTLS for this operation even in local mode.

Expenses first calls `CheckMembership`, then requests the school context. Its
workload certificate therefore also needs an entry in
`GROUPS_MEMBERSHIP_CHECK_CLIENT_FINGERPRINTS`. These lists authorize separate
methods. The PostgreSQL fixture explicitly configures both; a missing membership
entry fails the first check and the HTTP endpoint returns 503.

In [school-expense.ts](../../services/groups/src/school-expense.ts), the SQL checks the actor's active membership, the school flag, the disabled flag and the current minimum group size. Then Identity's `CheckTeacher` must return an explicit true. The Groups client uses `GROUPS_IDENTITY_TARGET` and `GROUPS_IDENTITY_TLS_DIR` with the existing workload credentials. It closes its channel after each lookup.

```sql
SELECT DISTINCT m.user_id::text AS "userId"
FROM group_invites i JOIN memberships m
  ON m.group_id=i.group_id AND m.user_id=i.decided_by AND m.status='active'
WHERE i.group_id=$1 AND i.channel='email' AND i.recipient IS NOT NULL
  AND i.decision='accept' AND m.user_id<>$2
ORDER BY "userId"
```

The dollar-prefixed values are SQL parameters. Here `$1` is the group ID and `$2` is the actor ID. An accepted email invitation and active membership define a joined student, as in Classes. The actor is excluded. Display names come from Identity in batches of at most 200, with the ID as a fallback for a missing name. A denied request returns no students. An unavailable teacher lookup fails closed.

## Verify

Run `pnpm exec vitest run tests/groups-membership-mtls.test.ts tests/teacher-splits-db.test.ts` with the disposable PostgreSQL test URL configured. The tests exercise certificate restrictions, current teacher status and joined membership.
