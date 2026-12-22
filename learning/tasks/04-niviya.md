# Niviya: task A01 to A08

[Task index](README.md) | [Previous](03-mohan.md) | [Next](05-integration.md)

Read these sections in numeric order. Source presence means implemented code exists; it does not by itself mean the task is signed off. Verification is recorded separately in [integration evidence](05-integration.md).

## NI-A01 · Contract alignment and UI shell

**Task goal:** Review distributed policy keys with owners; build web/admin navigation and shared states.

**Source:** [packages/browser/Workspace.tsx](../../packages/browser/Workspace.tsx). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function Workspace({ pages, actions, retainGroups, initial, labels }: Props) {
  const names = Object.keys(pages);
  const [active, select] = useState(initial && names.includes(initial) ? initial : names[0]);

  return <>
    <nav aria-label="Workspace">
      {names.map(name => <button key={name} type="button" aria-pressed={name === active}
        onClick={() => select(name)}>{labels?.[name] ?? name}</button>)}
      {actions}
    </nav>
    {names.map(name => {
      if (!retainGroups && ['Groups', 'Location', 'Albums'].includes(name) && active !== name) return null;
      return <section key={name} hidden={active !== name} aria-label={name}>
        <h1>{labels?.[name] ?? name}</h1>
        {pages[name]}
      </section>;
    })}
  </>;
```

**Language and syntax:** `Record<string, ReactNode>` maps page names to renderable content. Object.keys() returns names. `.map()` transforms each name into a button/section. `labels?.[name] ?? name` uses an optional label, falling back only when it is absent.

**Business logic and order:** Workspace turns named page components into navigation. Connected pages share one login owner. Groups, Location and Albums unmount when inactive so polling, sockets and photo requests stop. Labels can follow the prototype while internal page keys remain stable.

**Before → after:** this task adds contract alignment and ui shell to its dependencies (Reviewed domain contracts). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Leave the map tab and explain which effects must clean up.

**Acceptance target:** No client dependency on central policy API. This is the target from planning, not a claim that every environment has passed.

## NI-A02 · Email and invite delivery

**Task goal:** Implement notification inbox receipt, retry and mailbox adapter; connect optional SMS provider.

**Source:** [services/notifications/src/consumer.ts](../../services/notifications/src/consumer.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function consumer(valid:(value:unknown)=>boolean,
  recipient:(inviteId:string)=>Promise<string|undefined>) {
  return async ({stream,value,ack}:Entry) => {
    if (!valid(value)) throw Error('Invalid delivery envelope');
    const event = value as Event;
    if (event.version !== 1 || stream !== event.source + '.events' ||
        !(event.type === 'otp.requested' && event.source === 'identity' ||
          event.type === 'invite.created' && event.source === 'groups'))
      throw Error('Unexpected event or stream');
    const member = event.type === 'invite.created' && event.data.channel === 'email'
      ? await recipient(event.data.inviteId) : undefined;
    const outcome = await receive(event,member);
    // If acknowledgement fails, a redelivery hits the unique receipt constraint.
    await ack();
    return outcome;
  };
}

```

**Language and syntax:** This function returns another async function: the outer call injects dependencies, and the inner function handles one event. Destructuring `{ stream, value, ack }` extracts fields. `await ack()` is intentionally after receive().

**Business logic and order:** The consumer validates an envelope and confirms that its source matches the stream. It stores durable delivery work before acknowledging the event. Acknowledging first could lose a message on crash; duplicate receipts make redelivery safe.

**Before → after:** this task adds email and invite delivery to its dependencies (Identity and Groups event fixtures). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Simulate an acknowledgement failure and explain why redelivery must not send a second notification.

**Acceptance target:** Duplicate event sends once; real-delivery gaps tracked. This is the target from planning, not a claim that every environment has passed.

## NI-A03 · Web sign-in and admin MFA

**Task goal:** Build signup, code, refresh/logout and admin second-factor screens.

**Source:** [packages/browser/Shell.tsx](../../packages/browser/Shell.tsx). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const {code, ...profile} = Object.fromEntries(new FormData(event.currentTarget));
    void run(async () => {
      if (step === 'email') {
        await api('/auth/otp/request', 'POST', {email});
        setStep('code');
      } else if (step === 'mfa') {
        const result = await api<Session>('/auth/admin/session', 'POST', {code});
        enter({...result, tokenType: 'Bearer'});
      } else {
        const result = await api<Session>('/auth/otp/verify', 'POST', {email, code, ...(signup && {profile})});
        if (!admin) return enter(result);
        setSession(result);
        setStep('mfa');
      }
    });
  }
```

**Language and syntax:** FormEvent describes a browser form submission. preventDefault() keeps the browser from navigating. Object.fromEntries(new FormData(...)) turns form fields into an object. Object rest separates code from profile. Await ensures each server check succeeds before advancing UI state.

**Business logic and order:** The form first requests OTP, then verifies it. Admin login stores the ordinary session but does not open the workspace. It next calls the dedicated /auth/admin/session endpoint with an authenticator code; only the elevated credential unlocks policy pages.

**Before → after:** this task adds web sign-in and admin mfa to its dependencies (Identity contract). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Explain why refreshing an admin session returns to MFA instead of silently keeping elevation.

**Acceptance target:** Member cannot access admin actions. This is the target from planning, not a claim that every environment has passed.

## NI-A04 · Domain policy admin UI

**Task goal:** Build common editor components calling separate Identity, Groups, Media and Location endpoints.

**Source:** [apps/admin/features/policies/Editor.tsx](../../apps/admin/features/policies/Editor.tsx). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
export function Editor({domain}:{domain:Domain}) {
  const [scope, change] = useState('global');
  const [id, identify] = useState('');
  const [view, show] = useState<View>();
  const [reason, explain] = useState('');
  const [busy, wait] = useState(false);
  const [blocked, block] = useState(false);
  const [message, report] = useState('');
  const path = '/admin/policies/' + domain;

  function reset() {
    show(undefined); explain(''); report('');
  }

  async function request(save:boolean) {
    wait(true); report('');
    try {
      const query = new URLSearchParams({scopeType:scope});
```

**Language and syntax:** A string union restricts domain names during development. useState retains form values; an effect synchronizes data loading. Object spread copies known values into a new object. The backend still validates values received over HTTP.

**Business logic and order:** The editor targets the owning domain, loads current values/version and sends a scoped update with a reason and idempotency key. A member credential cannot become admin authority by showing this screen. Each owner must verify grants on every request.

**Before → after:** this task adds domain policy admin ui to its dependencies (Domain policy fixtures). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Try a region-scoped admin against a global policy edit and identify the expected denial.

**Acceptance target:** Each owner can save or fail independently. This is the target from planning, not a claim that every environment has passed.

## NI-A05 · Policy integration and history

**Task goal:** Connect actual endpoints, versions, scoped authorization and per-domain history evidence.

**Source:** [services/media/src/policies.ts](../../services/media/src/policies.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  async update(actorId: string, key: string, input: PolicyUpdate, requestId: string): Promise<PolicyView> {
    // Normalize before hashing so reordered JSON keys remain the same request.
    const hash = createHash('sha256').update(JSON.stringify([input.scope.type, scopeId(input.scope), input.expectedVersion,
      input.values.enabled, input.values.imageMaxBytes, input.values.groupStorageMaxBytes, input.reason])).digest('hex');
    return transaction(this.pool, async client => {
      await lockPolicies(client, true);
      const receipt = await client.query('SELECT request_hash, response FROM media.policy_receipts WHERE actor_id = $1 AND idempotency_key = $2', [actorId, key]);
      if (receipt.rowCount) {
        if (receipt.rows[0].request_hash !== hash) throw new MediaError(409, 'IDEMPOTENCY_MISMATCH', 'Key already used for a different policy edit');
        return receipt.rows[0].response as PolicyView;
      }
      const before = await this.view(client, input.scope);
      if (before.version !== input.expectedVersion) throw new MediaError(409, 'VERSION_CONFLICT', 'Reload the policy before editing');
      const changed = await client.query(`INSERT INTO media.policies
        (id, scope_type, scope_id, revision, enabled, image_max_bytes, group_storage_max_bytes)
        VALUES ($1,$2,$3,1,$4,$5,$6)
        ON CONFLICT (scope_type, scope_id) DO UPDATE SET revision = media.policies.revision + 1,
          enabled = EXCLUDED.enabled, image_max_bytes = EXCLUDED.image_max_bytes,
```

**Language and syntax:** SQL parameters separate data from commands. `ON CONFLICT` changes an existing scoped row. Async transaction callbacks keep related reads and writes on one client. Returning the saved receipt makes the same request repeatable.

**Business logic and order:** A policy edit checks the idempotency receipt and expected revision before changing values. It stores before/after audit data and outgoing work within the transaction. A successful UI save does not prove all domains implement the same history route; check each owner contract.

**Before → after:** this task adds policy integration and history to its dependencies (Feature owners implement endpoints). Later tasks reuse this behavior rather than repeating it.

**Exercise:** Retry an identical policy edit, then reuse the key with a changed payload and compare outcomes.

**Acceptance target:** Stale edit conflicts; local feature-off tested. This is the target from planning, not a claim that every environment has passed.

## NI-A06 · Cross-platform acceptance suite

**Task goal:** Exercise all planned screens and success/empty/denied/offline states.

**Source:** [tests/release-member-integration.test.ts](../../tests/release-member-integration.test.ts). The excerpt below is part of the implementation; follow the source link for the complete surrounding function.

```ts
  it('uses one real account for group creation, upload, processing, download and inbox', async () => {
    const owner = await env.nativeLogin();
    const outsider = await env.nativeLogin();
    const secret = new Secret({ size: 20 });
    writeFileSync(env.adminGrantsFile, JSON.stringify([{
      accountId: owner.identity!.userId, secret: secret.base32,
      grants: [{ domain: 'media', type: 'global' }],
    }]));
    const elevation = await env.trustedFetch(env.urls.identity + '/v1/auth/admin/session', {
      method: 'POST', headers: { Authorization: 'Bearer ' + await owner.access(),
        'X-CircleUp-Client': 'mobile', 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: new TOTP({ secret }).generate() }),
    });
    expect(elevation.status).toBe(200);
    const adminHeaders = { authorization: 'Bearer ' + (await elevation.json()).accessToken,
      'idempotency-key': randomUUID() };
    const policyPath = '/v1/admin/policies/media';
    const policy = await request(media, { url: policyPath + '?scopeType=global', headers: adminHeaders });
```

**Language and syntax:** describe groups tests; it names one case. expect(actual).toBe(expected) checks exact output. beforeAll builds providers and afterAll closes them. An opt-in environment flag prevents accidental use of ordinary databases. Local email/object storage are fixtures, even though credentials, SQL and RPC are real.

**Business logic and order:** The integration test signs up through real Identity, creates a real group, adds members through invitations, elevates via MFA, activates Media policy, uploads/processes/downloads an image and opens the inbox. It then revokes the login and checks Media/Notifications deny it.

**Before → after:** this task adds cross-platform acceptance suite to its dependencies (Web and Android). Later tasks reuse this behavior rather than repeating it.

**Exercise:** List exactly which services and providers this test proves, and which device/provider behavior it does not.

**Acceptance target:** Defects linked to owner and task. This is the target from planning, not a claim that every environment has passed.

## NI-A07 · Critical regression and traceability

**Task goal:** Run signup, invite, map, album and policy-change smoke; reconcile report.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** Every Stage A criterion has result.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.

## NI-A08 · Peer review and final demo

**Task goal:** Review Mohan PRs; record 21 Dec 18:00 IST milestone decision.

This is evidence, review or handoff work. It has no separate application handler, and is not automatically complete because A01–A06 have code.

**Required evidence:** All gaps explicit with recovery owner.

Read [the integration record](05-integration.md), inspect the exact candidate commit and follow the affected tests. Record the command, result, remaining failures and reviewer. Do not turn a skipped device test or a fake mailbox into production evidence.

**Exercise:** explain one complete journey aloud, point to its source files and show one allowed and one denied result.
