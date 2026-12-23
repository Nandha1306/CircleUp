# Pavi: task A01 to A08

[Task index](README.md) | [Previous](01-nandha.md) | [Next](03-mohan.md)

Read these sections in numeric order. Source presence means implemented code exists; it does not by itself mean the task is signed off. Verification is recorded separately in [integration evidence](05-integration.md).

## PA-A01 · Group model and owned policy

**Task goal:** Implement group/member/invite migrations and local size and joining-age policy.

**Source:** [services/groups/src/repositories/group.repository.ts](../../services/groups/src/repositories/group.repository.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export async function createGroup(
    name: string,
    currency: string,
    userId: string,
    region: string,
    groupMin: number
) {
    // Obtain a database connection from the pool
    const client = await getPool().connect();

    try {
        // Start a database transaction
        await client.query('BEGIN');

        // Insert the group and return its details
        const result = await client.query(
            `INSERT INTO groups (name, currency, region)
             VALUES ($1, $2, $3)
```

**Language and syntax:** Typed function parameters describe accepted inputs, not automatic runtime validation. SQL placeholders such as $1 receive separate values rather than string concatenation. A transaction commits related changes together or rolls them back.

**Business logic and order:** Group creation stores the group and owner membership consistently. Group policy belongs to Groups, which must enforce it even if a client displays stale values. Database constraints protect invariants when more than one request runs at once.

**Before → after:** this task adds group model and owned policy to its dependencies (Fixtures). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Trace the new group ID into its initial owner membership.

**Acceptance target:** Invalid range rejected; unique membership. This is the target from planning, not a claim that every environment has passed.

## PA-A02 · Create and invite

**Task goal:** Build create/list/member APIs and recipient-bound link/email/phone invites.

**Source:** [services/groups/src/actions.ts](../../services/groups/src/actions.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function registerActions(app: FastifyInstance) {
  const eligible = joinChecker(app);
  app.get(admin, async (r) => {
    if (!actor(r)?.admin) fail(403);
    if (memberMode()) requirePolicyAdmin(r, 'groups', { type: 'global' });
    const q = r.query as Record<string, string>;
    if (q.scopeType !== 'global' || q.scopeId !== undefined) fail(400);
    return policyView(await policy());
  });
  app.put(admin, async (r) => {
    const user = actor(r);
    if (!user?.admin) fail(403);
    if (memberMode()) requirePolicyAdmin(r, 'groups', { type: 'global' });
    const input = r.body as {
      scope?: { type: string };
      values?: Record<string, number>;
      expectedVersion?: string;
      reason?: string;
```

**Language and syntax:** Fastify registers handler functions at startup and calls them for matching requests later. Generic route types describe params/body to TypeScript. They do not replace server-side validation or authorization.

**Business logic and order:** Actions register routes for invitations and membership changes. Invitation creation must check the current owner and policy before storing the invitation. An email invitation targets a verified recipient; a link invitation follows the link-specific rules.

**Before → after:** this task adds create and invite to its dependencies (Verified-contact stub). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Create a link invitation, preview it, accept it as another member, then try reusing it.

**Acceptance target:** Wrong recipient and expired invite denied. This is the target from planning, not a claim that every environment has passed.

## PA-A03 · Atomic join and membership gRPC

**Task goal:** Lock capacity and accept once; implement CheckMembership.

**Source:** [services/groups/src/membership.ts](../../services/groups/src/membership.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export async function startMembership(port = 9102) {
  const server = new grpc.Server();
  server.addService(membershipService(), {
    CheckMembership: async (
      call: grpc.ServerUnaryCall<{ groupId: string; userId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      try {
        const {
          rows: [row],
        } = await getPool().query(
          `SELECT g.membership_revision AS revision,g.region,g.organization_id AS "organizationId",
 CASE WHEN g.is_disabled THEN 0 WHEN m.role='owner' THEN 2 WHEN m.role='member' THEN 1 ELSE 0 END AS role,
 (SELECT count(*) FROM memberships WHERE group_id=g.id AND status='active')>=p.min_size AS enough
 FROM groups g CROSS JOIN group_policy p LEFT JOIN memberships m ON m.group_id=g.id AND m.user_id=$2 AND m.status='active' WHERE g.id=$1`,
          [call.request.groupId, call.request.userId],
        );
        if (!row)
```

**Language and syntax:** A callback receives a request and a completion function. `await` waits for the SQL result. Destructuring such as `{ rows: [row] }` selects the first result row. An empty result must be handled before reading its fields.

**Business logic and order:** The private membership server answers whether a particular user currently belongs to a group and whether group features are available. Atomic joins must check capacity and update membership under the same database protection, or concurrent requests can overfill a group.

**Before → after:** this task adds atomic join and membership grpc to its dependencies (Identity eligibility contract). Later tasks reuse this behavior rather than repeating it.

**Exercise:** With one remaining place, run concurrent accepts and explain why at most one should succeed.

**Acceptance target:** Two final-seat joins yield one success. This is the target from planning, not a claim that every environment has passed.

## PA-A04 · Group screens and ownership

**Task goal:** Build web/mobile group flow, transfer, remove and leave.

**Source:** [packages/groups-ui/Groups.tsx](../../packages/groups-ui/Groups.tsx). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function Groups({
  MapView,
  GroupCard,
  origin,
  Button,
  Field,
  Line,
  initial = '',
  session, locationOrigin, feed,
}: Controls) {
  const [account, switchTo] = useState(1);
  if (session?.identity) return <Panel key={session.identity.userId + '/' + session.identity.sessionId}
    {...{ account: 0, MapView, GroupCard, origin, Button, Field, Line, initial, session, locationOrigin, feed }} />;
  return (
    <>
      <Line text={'Local demo · User ' + account} />
      <Line text={'user' + account + '@example.test · +1202555010' + account} />
      {[1, 2, 3]
```

**Language and syntax:** React components return JSX, the syntax used to describe the screen. Props are arguments supplied by a parent. `session?.identity` safely reads identity only when session exists. A key tied to user/session forces old account state to unmount.

**Business logic and order:** The connected screen receives the existing member session rather than selecting a synthetic account. It sends that credential with group requests and refreshes state after a mutation. Server checks still decide owner authority; UI buttons are only presentation.

**Before → after:** this task adds group screens and ownership to its dependencies (Client shells). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Sign out while viewing a group and verify that the next login cannot see the previous account state.

**Acceptance target:** Owner transfers before leaving. This is the target from planning, not a claim that every environment has passed.

## PA-A05 · Location lifecycle and local policy

**Task goal:** Persist shares/pins; atomic stop/point TTL; enforce own duration and feature switch.

**Source:** [services/location/src/routes.ts](../../services/location/src/routes.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
async function cleanup(db: pg.Pool | pg.PoolClient) {
  if (db instanceof pg.Pool) {
    const client = await db.connect();
    try { await client.query('BEGIN'); await cleanup(client); await client.query('COMMIT'); }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    return;
  }
  const affected = producerEnabled() ? (await db.query(
    `SELECT gid FROM location_shares WHERE NOT stopped AND ends<=clock_timestamp()
     UNION SELECT s.gid FROM location_points p JOIN location_shares s ON s.id=p.share WHERE p.expires<=clock_timestamp()
     UNION SELECT gid FROM location_pins WHERE expires<=clock_timestamp()`,
  )).rows : [];
  await db.query(
    'UPDATE location_shares SET stopped=true WHERE NOT stopped AND ends<=clock_timestamp()',
  );
  await db.query(
    'DELETE FROM location_points WHERE expires<=clock_timestamp() OR share IN (SELECT id FROM location_shares WHERE stopped)',
```

**Language and syntax:** `pg.Pool | pg.PoolClient` allows either a pool or a transaction client with the operations needed here. A union means either type. `await` makes SQL cleanup order explicit; deleting coordinates before notifying readers prevents a fresh snapshot from returning expired data.

**Business logic and order:** Location data has a lifecycle: start with consent, accept fresh points while active, stop or expire, then remove protected coordinates. Cleanup identifies affected groups so downstream screens can invalidate old snapshots. Stop/expiry are business events, not just visual changes.

**Before → after:** this task adds location lifecycle and local policy to its dependencies (Membership RPC). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Follow one share from start through stop and identify where coordinates become unreadable.

**Acceptance target:** Late point cannot restart stopped share. This is the target from planning, not a claim that every environment has passed.

## PA-A06 · Web and mobile maps

**Task goal:** Connect map snapshot, consent and stop controls to live feed.

**Source:** [packages/location-ui/Location.tsx](../../packages/location-ui/Location.tsx). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function Location({ account, id, MapView, Line, Button, session, locationOrigin, liveMode, liveSnapshot }: Props) {
  const [data, setData] = useState(empty),
    [visible, foreground] = useState(true),
    [status, setStatus] = useState('Connecting…'),
    [busy, setBusy] = useState(false),
    [consent, confirm] = useState(false),
    [message, say] = useState(''),
    [place, choose] = useState(0),
    [revision, refresh] = useState(0);
  const epoch = useRef(0),
    own = useRef<string | undefined>(undefined);
  const [clock, tick] = useState(Date.now());
  const origin = (locationOrigin ?? 'http://127.0.0.1:8105') + '/v1/groups/' + id + '/location';
  // A timeout clears stale coordinates even on a connection that hangs.
  async function request(path = '', method = 'GET', body?: object) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
```

**Language and syntax:** Props pass behavior as functions, including MapView. React effects connect work to component lifetime; returning a cleanup function cancels it. An AbortController signals that an obsolete network request should stop.

**Business logic and order:** The shared location screen uses a platform renderer for the map and a transport for protected API calls. Its session and selected group determine which snapshot is authorized. Timers and pending requests must stop when the screen or account changes.

**Before → after:** this task adds web and mobile maps to its dependencies (Mohan permissions; Nandha socket). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Switch groups during a slow location request. Explain how the old result is prevented from becoming the new map.

**Acceptance target:** Both clients clear revoked point. This is the target from planning, not a claim that every environment has passed.

## PA-A07 · Concurrency and latency proof

**Task goal:** Test join bursts, offline resume and point ordering; record timings.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** N-01 under 2s; N-02 p95 under 3s.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.

## PA-A08 · Review and demo repair

**Task goal:** Review Nandha PRs, fix group/location blockers and join demo.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** Acceptance evidence linked.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.
