# 03 · Download my data

Previous: [02 · Scoped owner policies and conditional snapshots](02-scoped-policy-and-client-flow.md) · [Index](README.md) · Next: [04 · Delete my account](04-delete-my-account.md)

This lesson covers the read-only **Download my data** feature (first part of APP-US-008). [Lesson 04](04-delete-my-account.md) covers account deletion.

## Before and after

| Before | Now |
| --- | --- |
| Members could view some data screen by screen, with no way to download their own copy | A signed-in member can download one JSON file with their own records from all eight services |
| No `/export` endpoints existed on the member services | Each owning service exposes one read-only `GET /v1/.../export` endpoint backed by `src/export.ts` |
| No shared export client existed in `packages/member-ui` | `packages/member-ui/export.ts` provides `collectMyData`, `exportFileName`, and `ExportData` |
| Web profile and mobile screens had no data-download control | Web shows **Download my data** under Profile; mobile shows it in `RealtimeMemberApp` and `ConnectedGroups` |

## Flow from button to file

```mermaid
flowchart LR
  Btn["Member taps Download my data"] --> Client["collectMyData (8 parallel GETs)"]
  Client --> S1["identity: /v1/auth/export"]
  Client --> S2["groups: /v1/groups/export"]
  Client --> S3["location: /v1/location/export"]
  Client --> S4["media: /v1/media/export"]
  Client --> S5["notifications: /v1/notifications/export"]
  Client --> S6["expenses: /v1/expenses/export"]
  Client --> S7["calls: /v1/calls/export"]
  Client --> S8["events: /v1/events/export"]
  S1 --> All["Promise.all succeeds?"]
  S2 --> All
  S3 --> All
  S4 --> All
  S5 --> All
  S6 --> All
  S7 --> All
  S8 --> All
  All -- "Yes" --> File["Save circleup-my-data-YYYY-MM-DD.json"]
  All -- "Any fails" --> Err["Abort rest, show generic retry error"]
```

## Why every service answers for its own data

CircleUp splits ownership across separate PostgreSQL databases (`circleup_identity`, `circleup_groups`, `circleup_location`, `circleup_media`, `circleup_notifications`, `circleup_expenses`, `circleup_calls`, and `circleup_events`). Each service exposes one read-only function `memberExport(db, userId)` in its own `src/export.ts` and one `GET` route using that service's existing authentication, error format, and database pool.

Keeping each query inside its owning service means no service needs database credentials for another service, and schema changes stay local to the team that owns the table.

Every route sends `Cache-Control: no-store` so browsers and shared proxies never save a private export. In [policy-http.ts](../../packages/server/policy-http.ts), `installSnapshotValidators` skips `/v1/groups/export` so it does not overwrite `no-store` with `private, no-cache` or attach an `ETag`. In [services/events/src/routes.ts](../../services/events/src/routes.ts), the `onSend` hook keeps `no-store` on `/v1/events/export`.

## TypeScript and Fastify pieces beside the code

### 1. Explicit columns and timezone-safe dates

From [services/identity/src/export.ts](../../services/identity/src/export.ts):

```ts
    `SELECT
      a.id,
      a.email,
      a.display_name AS "displayName",
      a.date_of_birth::text AS "dateOfBirth",
      a.region,
      a.consent_version AS "consentVersion",
      a.created_at AS "createdAt",
      EXISTS (SELECT 1 FROM identity.teachers t WHERE t.account_id = a.id) AS teacher
    FROM identity.accounts a
    WHERE a.id = $1`,
```

- **Why explicit columns instead of `SELECT *`?** Tables often contain secrets added later (like `upload_token`, `object_key`, `fingerprint`, or push keys). Naming each column makes sure new internal columns can never leak into a download by accident.
- **`::text` on `date_of_birth`:** PostgreSQL `DATE` values have no timezone. Casting to `text` returns `'2000-05-10'` directly instead of letting the JavaScript `Date` driver shift the day in UTC.
- **`AS "displayName"`:** Quotes keep camelCase in the result object. Without quotes, PostgreSQL lowercases column aliases to `displayname`.
- **`$1` parameter:** Values are sent separately from the SQL text, so user input cannot change query structure.
- **`userId` comes only from the verified session or token**, never from a query parameter, body, or custom header.

### 2. Picking only safe fields from `jsonb`

From [services/location/src/export.ts](../../services/location/src/export.ts):

```ts
function pickPin(value: unknown): ExportedPinPosition {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const position: ExportedPinPosition = {
    latitude: Number(raw.latitude),
    longitude: Number(raw.longitude),
  };

  if (typeof raw.label === 'string') {
    position.label = raw.label;
  }

  return position;
}
```

- `unknown` is TypeScript's safe type for data whose shape has not been checked yet. Checking `typeof value === 'object'` before casting prevents crashes on unexpected data.
- Copying only `latitude`, `longitude`, and `label` (or `capturedAt` and `accuracyMeters` for points) ensures extra properties inside a stored `jsonb` column can never slip into the export.

### 3. Money as strings for `bigint` columns

In [services/expenses/src/export.ts](../../services/expenses/src/export.ts), `total_minor` and `amount_minor` are PostgreSQL `bigint` columns. JavaScript's `number` type loses precision for very large integers, so the `pg` driver returns `bigint` values as strings (such as `'1000'` for 10.00 INR in paise). Leaving them as strings matches what the Expenses API already returns.

### 4. All-or-nothing parallel client requests

From [packages/member-ui/export.ts](../../packages/member-ui/export.ts):

```ts
    const results = await Promise.all(
      EXPORT_PARTS.map(part => {
        const origin = options.origins[part.service].replace(/\/$/, '');
        const webIdentity = part.service === 'identity' && options.platform === 'web';

        const headers: Record<string, string> = webIdentity
          ? { 'X-CircleUp-Client': 'web' }
          : {
              Authorization: `Bearer ${token}`,
              ...(part.service === 'identity' ? { 'X-CircleUp-Client': 'mobile' } : {}),
            };

        const credentials: RequestCredentials = webIdentity ? 'include' : 'omit';

        return fetchPart(send, origin + part.path, headers, credentials, options.signal, controllers);
      }),
    );
```

- **`Promise.all(...)`** starts all eight requests at the same time and resolves only when **all eight** succeed.
- **Why all-or-nothing?** If Calls or Expenses is temporarily down, silently leaving out that section would give the member an incomplete file that looks complete. Instead, `catch` aborts the remaining in-flight requests and throws `'Could not collect all your data. Please try again.'`.
- **15-second limit with `AbortController`:** Each request builds its own `AbortController` and `setTimeout(..., 15_000)` because React Native does not provide `AbortSignal.timeout`.
- **Web vs mobile transport on Identity:** Identity's `memberCredential` refuses mixing web cookies with a `Bearer` header. When `platform === 'web'`, only `/v1/auth/export` uses `credentials: 'include'` and `X-CircleUp-Client: web` (matching `GET /v1/auth/profile`); all other seven requests and default/mobile requests send `Authorization: Bearer` with `credentials: 'omit'` and `cache: 'no-store'`.
- **Ignoring late replies:** `ExportData` tracks a `lifecycle` ref counter and aborts its active controller on unmount or when `sessionKey` changes (sign-out or account switch), so a slow response from a previous login is never shown or saved.

### 5. Saving the file on web and mobile

- **Web ([MemberProfile.tsx](../../apps/web/features/MemberProfile.tsx)):** Turns the object into a `Blob`, creates a temporary URL with `URL.createObjectURL`, clicks a hidden `<a download>` element, removes the element, and calls `URL.revokeObjectURL` ten seconds later, because some browsers read the file just after the click.
- **Mobile ([ExportMyData.tsx](../../apps/mobile/features/shell/ExportMyData.tsx)):** Writes the JSON to `new File(Paths.cache, fileName)` using `expo-file-system`, opens the native share sheet with `expo-sharing`, and deletes the cache file in `finally` so no copy stays on disk after sharing.

## Concrete trace: Ana downloads her data

Suppose **Ana** (`userA`, `ana@example.test`) is signed in. **Ben** (`userB`, `ben@example.test`) shares a circle with her, and **Cam** (`userC`) sent Ana a parent-link request that Ana has not answered yet.

1. Ana taps **Download my data**. `exportFileName(new Date('2026-12-25T10:00:00Z'))` picks `circleup-my-data-2026-12-25.json`.
2. `collectMyData` sends all eight `GET` requests in parallel. None of the URLs contain her access token.
3. **Identity** returns Ana's `profile` (with `dateOfBirth: '2000-05-10'`), her session times (no session id or refresh token), and answered `parentLinks` (omitting Cam's unanswered link because `guardian_id IS NULL`). `adultNoticeAt` is when the notice was created (the "you are now 18" message), or `null` if there was none.
4. **Groups** returns Ana's circle memberships (including any circle she left or was removed from) and her own join requests without who decided them.
5. **Location** returns Ana's shares, points on her own live shares, and unexpired pins—filtering out Ben's pins and Ana's expired pins.
6. **Media** returns metadata for Ana's non-deleted photos only—no image bytes, no `object_key`, and no `upload_token`.
7. **Notifications** returns Ana's notifications, her preferences (or `null`), and device platforms (`android`/`ios`/`web`) with `updatedAt`—no push tokens, endpoints, or keys.
8. **Expenses** returns expenses Ana created, paid, or has a share in (with `paidByMe`, `createdByMe`, `myShare` as a string or `null`) and her repayments (`direction: 'paid' | 'received'`, `amount` as a string)—no `userB`.
9. **Calls** returns calls Ana started, joined, declined, or received one-to-one (`oneToOne: true`, `startedByMe: false`) without checking current group membership—no `userB` and no room token.
10. **Events** returns events Ana created (with `cancelledAt`), events she cancelled, her RSVPs (with `eventTitle`), polls she created, and her poll votes (with `question` and chosen option label).
11. All eight succeed, so `collectMyData` combines them under `{ exportedAt, format: 1, account, circles, location, photos, notifications, expenses, calls, events }` and saves the file.

## What is left out and why

| Left out | Reason |
| --- | --- |
| Other members' user ids, emails, names, and locations | Privacy rule: one member's export must never expose another person's data |
| Tokens, refresh digests, push endpoints/keys, session ids, room tokens | Credentials and internal identifiers could be abused if the file is shared or leaked |
| Object keys, upload tokens, idempotency keys, request fingerprints | Internal storage/retry details, not member data |
| Policy tables and admin audit records | Operational/admin records, not personal member content |
| Unanswered incoming parent-link invitations | Not yet linked to the member's `account_id` |
| Deleted photos (`status = 'deleted'` or `deleted_at IS NOT NULL`) | Already deleted by the uploader or circle owner |
| Expired location points/pins and points from stopped shares | Short-lived data that is no longer active |
| Waiting teen tokens on `/v1/auth/export` | A waiting teen has no full session; `/v1/auth/export` keeps the same live-session check as `/v1/auth/profile` |

## Current limits

- **Photos are listed, not included.** Only metadata (`id`, `circleId`, `bytes`, `contentType`, `caption`, `status`, `createdAt`) is exported.
- **No pagination.** Each service returns all matching rows in one response, so a very large account produces a large JSON file and holds it in memory while downloading.
- **Static OpenAPI contracts and Swagger filters** are updated in [docs v2/openapi.json](../../docs%20v2/openapi.json), [services/media/src/swagger.ts](../../services/media/src/swagger.ts), and [services/events/src/swagger.ts](../../services/events/src/swagger.ts).

## Files and tests

- Service exporters and routes: `services/*/src/export.ts` and `services/*/src/routes.ts` for all eight services.
- Shared client: [packages/member-ui/export.ts](../../packages/member-ui/export.ts).
- Clients: [apps/web/features/MemberProfile.tsx](../../apps/web/features/MemberProfile.tsx), [apps/mobile/features/shell/ExportMyData.tsx](../../apps/mobile/features/shell/ExportMyData.tsx), [apps/mobile/RealtimeMemberApp.tsx](../../apps/mobile/RealtimeMemberApp.tsx), [apps/mobile/features/shell/ConnectedGroups.tsx](../../apps/mobile/features/shell/ConnectedGroups.tsx).
- Tests:
  - [tests/member-export.test.ts](../../tests/member-export.test.ts) checks parallel URLs, headers, no token in URL, all-or-nothing failure, and filename formatting.
  - [tests/member-export-db.test.ts](../../tests/member-export-db.test.ts) (skipped unless `EXPORT_TEST_URL` is set) creates a throwaway database per service, runs migrations, inserts member A/B rows, verifies isolation and secret omission, and checks empty results (or refusal for an unknown account in Identity).
  - [tests/member-export-routes.test.ts](../../tests/member-export-routes.test.ts) checks `401` and `Cache-Control: no-store` for requests without a valid login for Identity, Groups, Location, Media, Notifications, and Expenses (Calls and Events require DB/peer setup before registering routes, so they are skipped in that file).

## Practice

**Exercise:** Suppose a new column `internal_note text` is added to `events`. Does `services/events/src/export.ts` return it? What would you need to change if a member *should* see it in their download?

**Interview questions:**
1. Why is `Promise.all` (failing the whole download if one service fails) safer than returning a partial file with the missing sections omitted?
2. Why does `services/identity/src/export.ts` cast `date_of_birth::text` in SQL instead of calling `.toISOString().slice(0, 10)` on a JavaScript `Date`?
