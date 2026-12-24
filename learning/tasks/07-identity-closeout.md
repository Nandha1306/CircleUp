# 07 · Identity profile and release closeout

Later policy completion and its acceptance boundaries are recorded in
[09 · Cross-domain policy and gateway closeout](09-policy-closeout.md).

[Task index](README.md) | [Previous · Local runtime](06-local-runtime.md) | [Next · Delivery decisions](08-delivery-decisions.md)

This increment addresses the profile portion of CU-041 and records evidence for INT-A-NANDHA, CU-061, CU-038 and CU-062. A local test result is not team acceptance or a production rollout.

## Before and after

| Area | Before | After |
| --- | --- | --- |
| Profile page | Email decoded from the login credential and a static label | Loads the stored account profile and saves its display name |
| Profile API | No self-profile handler | GET/PATCH `/v1/auth/profile` on Identity port 8101, through existing APISIX routing |
| DOB protection | Registration stores DOB; later login does not update it | Profile updates explicitly reject DOB and all fields except displayName |
| Account selection | No profile operation | Only the account from a verified, active session is used |
| Schema migration | Existing Identity accounts | Same table and columns; no migration or backfill |
| Fresh checkout | Gateway assumed ignored `.tmp` already existed | Gateway creates the scratch parent before allocating its unique configuration directory |

## Follow one request

For a mobile request, send `X-CircleUp-Client: mobile` and the existing Bearer access credential. For web writes, send `X-CircleUp-Client: web`, the configured exact Origin and the existing HttpOnly access cookie. Browsers omit Origin on same-origin GETs: this read-only case additionally requires `Sec-Fetch-Site: same-origin` and the web client header. Missing metadata, cross-site reads without a trusted Origin and writes without Origin are denied. Browser JavaScript cannot forge the `Sec-Fetch-*` headers or read an HttpOnly cookie. The trusted Origin check protects cookie writes from another website. PATCH is now included in Identity's CORS methods. CORS means the rules a browser applies to cross-origin calls; it does not replace authentication.

The [route](../../services/identity/src/routes.ts) uses the established transport, then asks the session service to verify the signed credential and the stored login:

```ts
const sameOriginRead = request.method === 'GET' &&
  request.headers['x-circleup-client'] === 'web' &&
  request.headers.origin === undefined &&
  request.headers['sec-fetch-site'] === 'same-origin';
const client = sameOriginRead
  ? 'web'
  : sessionClient(request, dependencies.webOrigin!, dependencies.adminWebOrigin);
const identity = await dependencies.sessions.authenticate(accessCredential(request, client));
return { accountId: identity.accountId, profile: dependencies.profile };
```

`const` declares a local value. `await` waits for an asynchronous operation before continuing. `identity.accountId` reads the verified account ID. The returned object carries that ID and the configured profile service to the handler. The handler's `{ accountId, profile }` syntax, called destructuring, gives each property a local name. The exclamation mark after `webOrigin` is TypeScript's non-null assertion: it tells the compiler the value exists. The route's startup guard already requires it when sessions are configured; the assertion itself is not a runtime check.

The order matters: select the credential transport, authenticate it, then select the account. A request never supplies a target account ID. Alice therefore cannot read Bob by changing a URL or JSON ID. A revoked login gets 401 before the profile repository runs. Every response under `/v1/auth/` uses `Cache-Control: no-store`, including profile responses, to discourage HTTP caches from retaining personal data.

## Runtime validation and the service

TypeScript describes code while developing; runtime validation checks actual network input. The PATCH schema requires `displayName`, limits it to 80 characters and rejects other keys. The existing `assertProperties` hook runs before Fastify can remove unknown keys. This prevents `{displayName: 'Ana', dateOfBirth: '2001-01-01'}` from silently becoming a successful name update.

The [profile service](../../services/identity/src/profile.ts) also handles names that contain only spaces:

```ts
async rename(accountId: string, displayName: string): Promise<MemberProfile> {
  const name = displayName.trim();
  if (!name || displayName.length > 80) {
    throw new IdentityError(400, 'INVALID_REQUEST', 'Provide a display name of 1 to 80 characters');
  }
  return this.requireAccount(await this.repository.rename(accountId, name));
}
```

`accountId: string` declares a parameter and its type. `Promise<MemberProfile>` says this asynchronous function eventually returns a profile. `trim()` removes surrounding spaces; `!name` is true for an empty string. `||` means either condition is enough to reject the input. Throwing the existing `IdentityError` lets the HTTP error handler produce safe Problem JSON.

For example, `'  Ana Updated  '` becomes `'Ana Updated'`. A valid name reaches the repository; `'   '` does not. An account removed between authentication and storage returns a stable 401 rather than an undefined success result.

## SQL owns persistence, not permissions

The [PostgreSQL repository](../../services/identity/src/profile-repository.ts) uses fixed columns and parameterized values:

```ts
const publicColumns = `id, email, display_name AS "displayName", region, true AS "dateOfBirthLocked"`;

const result = await this.pool.query<MemberProfile>(
  `UPDATE identity.accounts SET display_name=$2 WHERE id=$1 RETURNING ${publicColumns}`,
  [accountId, displayName],
);
return result.rows[0];
```

The backticks create a template string. `${publicColumns}` inserts a developer-owned constant, never submitted SQL. `$1` and `$2` are PostgreSQL placeholders: values come separately from `[accountId, displayName]`. `AS "displayName"` maps the database's snake_case name into the API's camelCase name. `RETURNING` returns the saved row from the same statement, so another query is unnecessary.

Only `display_name` is assigned. DOB, email, region, consent and authority have no assignment in this operation. The public column list never selects DOB or consent. `dateOfBirthLocked: true` describes this API's rule; it is not a database trigger and does not prohibit privileged migration SQL. Administrative correction and role/region changes need their own approved flows.

## Client ownership and the web screen

The existing [MemberSession](../../packages/member-ui/session.ts) adds `profile(displayName?, signal?)`. A question mark marks an optional parameter. Without a name it sends GET; with a name it sends PATCH. It calls `access()` first so the same login owner can refresh an expiring credential. Web keeps its cookie transport; mobile sends its Bearer credential. No second login or browser storage is added.

```ts
const epoch = this.generation;
const token = await this.access(signal);
if (epoch !== this.generation) throw new Error('Session changed');
// The existing call method sends GET or PATCH using the selected transport.
if (epoch !== this.generation) throw new Error('Session changed');
```

`generation` is a counter incremented when the session is disposed. It is checked both after obtaining credentials and after the response. If logout wins the credential wait, no profile request starts; if the response arrives after logout, it is discarded. This prevents a delayed cookie-based write from starting for a replacement login and prevents one account's delayed response from being treated as the next account's profile.

[MemberProfile.tsx](../../apps/web/features/MemberProfile.tsx) uses React state for the loaded profile, editable name and feedback. Its `useEffect` loads once for the current session and aborts the read when unmounted. `useState` stores values across renders; its setter asks React to render the new value. Submitting the form waits for the saved response and uses the server's trimmed name. Loading failures expose a retry button; save failures retain the draft. The page tells the member that DOB is locked without displaying the private date.

The shared session method supports both transports. A new physical mobile profile screen is not included; mobile device acceptance remains open.

## Verification commands

Use Node 24 and installed workspace dependencies:

```sh
pnpm exec vitest run tests/identity-profile.test.ts tests/member-session.test.ts --maxWorkers=1
pnpm typecheck
pnpm contracts
pnpm integration:verify
```

The focused tests check allowed names, unknown/locked fields, credential transport, foreign Origins, missing/removed accounts, revoked sessions and late responses. The integration suite uses actual PostgreSQL and APISIX to verify persisted changes, a separate account, unchanged DOB and denial after logout. The Chrome journey edits the profile through the normal member workspace. Local OTP delivery remains the explicit fake mailbox.

The shared local HTTPS adapter now preserves response headers when creating its Fetch `Response`. Previously it retained only status/body, making an APISIX `Cache-Control` assertion read `null` even when Identity supplied the header. The adapter copies each header value, including repeated values, before resolving the response. This changes test/local client fidelity, not the production HTTP header policy.

The existing CI event-delivery job now also runs `pnpm integration:verify` after installing Chromium and checking transport. Its runner owns a separate Compose project and loopback ports; it does not read developer `.env` files. This adds the connected member/profile/browser flow to required CI instead of relying only on local opt-in evidence. Changing a CI step is not proof it passed; see the executed results below for the actual environment verified.

If a fresh Windows run times out during Fastify's first schema compilation, rerun the focused suite with one worker before changing application behavior. Missing `@fastify/*` packages indicate workspace dependencies are missing; install the workspace normally with `pnpm install --frozen-lockfile`. Do not treat a missing dependency as an application failure or widen production permissions to make a local test pass.

## Task evidence and remaining scope

| Task | Evidence / honest status |
| --- | --- |
| INT-A-NANDHA | Core integration merged through PR #35 as `be358ec`; deployment and owner acceptance remain separate |
| CU-061 | Local signup/group/realtime/Media/Inbox/browser journey verified in PR #35; this increment adds profile acceptance |
| CU-038 / CU-062 | Cleanup defect fixed in PR #35; this increment fixes fresh-checkout gateway startup and the missing self-profile path. No claim that every platform/backend defect is resolved |
| CU-041 | Existing JWT/session/refresh/logout plus profile read/name update and DOB protection. Remaining client/owner acceptance must be recorded; production rollout is separate scope |
| CU-040 | Existing adult registration/mock OTP/age validation retained. User-type taxonomy and guardian/student/teacher enrollment remain pending; this task is not fully closed |
| CU-096 | Current boundaries and unresolved owner/provider decisions are recorded in the next guide; team sign-off cannot be inferred from implementation |

Do not mark an Excel task Done solely because a handler exists. Match the entire acceptance scope and link the executed evidence. The live sheet is not automatically updated by this code change.

### Original tracker reconciliation · snapshot before PR #38 merge

Use the [original master Tracker](https://docs.google.com/spreadsheets/d/1QQPGrBOUH8EN3gBO4m1HdLQDOyrNzI8y/edit?gid=1457933889#gid=1457933889) as the task baseline. Nandha confirmed that yellow master rows define MVP scope. There are **16 Nandha MVP tasks**: CU-040, CU-041, CU-026, CU-027, CU-028, CU-024, CU-036, CU-115, CU-137, CU-061, CU-038, CU-062, INT-A-NANDHA, CU-042, CU-072 and CU-144. The personal Nandha tab does not currently mirror all master yellow fills, so its colours must not be used as a competing MVP definition.

INT-A-NANDHA is no longer unexecuted/Planned: core integration was implemented, verified and merged through #35. Its appropriate implementation category is Implemented (local), with owner acceptance still unrecorded. At this tracker review, #38 was open/draft and unmerged, so its profile follow-up could not yet be reported as existing release behavior. Delivery state must be read from Git/PR evidence; see the [later worktree reconciliation](../git-and-ci/02-worktree-reconciliation.md). CU-041's remaining client/owner acceptance must be recorded rather than assuming that a merge alone closes the whole task.

CU-040 explicitly asks for **mock OTP**. Real email delivery must not be invented as a blocker for that task; its remaining gap is user-type/enrollment scope. CU-061's automated journey already covers Media albums and Inbox; remove stale claims that album integration is missing. It requests a demo on dev, so record that agreed acceptance separately rather than imposing unrelated production rollout requirements. CU-038/CU-062 retain In progress because individual fixes do not close an unspecified defect backlog. CU-096 remains outside the yellow MVP set and requires actual team sign-off.

Pending yellow feature implementation: CU-042 teen/waiting-parent, CU-072 guardian consent/relationships and CU-144 complete Identity/Group admin operations. Other non-yellow planned assignments remain APP-US-004, 005, 007, 008, 009, 010, 011 and 012; they are not silently added to the yellow MVP set.

The original was publicly readable but **View only** in this session. No live workbook edit or accepted status is claimed. Prepared updates preserve master IDs, dates, ownership, existing status vocabulary and yellow fills. After applying the one proposed category change (INT-A-NANDHA), expected owner counts are 7 implemented locally, 13 partial/in progress and 11 planned, with 0 accepted out of 31. These counts are projected until an editor saves and verifies the original sheet.

## Extend and practice

To add another editable field, agree its business rule first, then update the schema, service, fixed repository assignment, OpenAPI, UI and denial/persistence tests together. Never accept a whole request object as arbitrary database columns. For DOB correction, design a separately authorized, audited process rather than removing the unknown-key guard.

Exercise: trace `PATCH {displayName: '  Ana  '}` from browser cookies to the trimmed database row. Interview question: why does a TypeScript interface alone fail to prevent a malicious JSON body from attempting to change DOB?

## Executed verification · 22 December 2026

On Node 24.24.0, lint, root/mobile type checks and contract validation passed (62 paths, 22 event examples). The maintained suite passed **309 tests**, with 110 opt-in skips, using `pnpm test --maxWorkers=2`. Server, web and admin builds passed. The focused profile/session run passed 17 tests, including the logout-before-request race.

`pnpm integration:verify` passed **12 tests**, with one older standalone browser case skipped. The connected Chrome workspace, native credential adapter, persisted self-profile, account isolation, DOB rejection and revoked-session denial ran successfully. The separate dedicated-database run of `identity-registration-db.test.ts` and `identity-sessions-db.test.ts` passed **23 tests** with no skips, covering OTP persistence/attempts/expiry, UTC ages, refresh/replay, logout, HTTPS cookies and private eligibility.

The first fresh-checkout integration attempt failed before gateway startup because `.tmp` was absent; the helper fix resolved it. The browser round exposed same-origin GET metadata handling and the HTTPS adapter's missing response headers; the final stable run passed after those fixes. No production provider, installed Android build or team acceptance is claimed. CI results must be checked on the published revision separately.

The first hosted run passed ordinary checks, Identity DB, transport and six images, but the newly enabled connected job found a Linux fixture binding gap: APISIX's Docker host bridge cannot reach a Node listener bound only to host loopback. The existing A06 fixture binding now covers release-gateway acceptance too, and Media/Notifications reuse the same returned `fixtureHost`. Non-Windows gateway acceptance binds `0.0.0.0` only with `CIRCLEUP_LOCAL_MTLS=1`; the composition already refuses production. Ordinary local listeners stay on `127.0.0.1`. Returned client URLs remain loopback and still verify TLS. The final Linux rerun is recorded separately rather than treating Windows success as Linux evidence.
