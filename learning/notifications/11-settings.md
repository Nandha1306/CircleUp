# 11. Notification settings you can read and change

[Previous lesson](10-activity-notices.md) | [Index](README.md)

A member chooses email on or off, browser notices on or off, and which circles are muted.

## Before and after

| Step | Before | Now |
|---|---|---|
| Read the choices | No request existed | `GET /v1/notifications/preferences` |
| Web form | Empty, with a warning and a "Replace all previous settings" box | Shows the saved choices |
| Failed load | Did not matter, the form was always empty | No form, only **Try again** |
| Phone | No screen | **Notifications → Notification settings** |

There is no new table or migration. The database already had the row; nobody could read it.

## Follow one request

Ana has email on and muted two circles: Hikers, and a circle she has since left.

```text
1. Screen opens → GET settings → { email: true, push: false, mutedGroupIds: [left, hikers] }
2.              → GET circles  → Hikers, Family
3. Ana unmutes Hikers. Only the screen changes.
4. Save → PUT { email: true, push: false, mutedGroupIds: [left] }
5. The server answers with what it stored, and the screen shows that.
```

PUT replaces the **whole** row. That is why the screen must know every old value first.

## The server: what to say when there is no row

[`readPrefs`](../../services/notifications/src/repositories/notification.repository.ts) reads
one row. Many members never saved anything, so there may be none:

```ts
return result.rows[0] ?? { email: false, push: true, mutedGroupIds: [] };
```

`??` means "use the right side when the left side is `null` or `undefined`". The two
channels differ on purpose, because the code that sends uses these values:

| File | Without a row | Result |
|---|---|---|
| [`delivery.ts`](../../services/notifications/src/delivery.ts) | `COALESCE(email_enabled,false)` | No email |
| [`browser-push.ts`](../../services/notifications/src/browser-push.ts) | `COALESCE(p.push_enabled,true)` | Notices are sent |

`COALESCE` is the SQL version of `??`. If you change a default there, change it here too. A
test runs both senders without a row and compares them with the answer.

The [route](../../services/notifications/src/routes.ts) takes the member from the signed
session, never from the address, so nobody can ask for another person's settings.
`Cache-Control: no-store` tells browsers and proxies not to keep a copy.

## Shared code: one set of rules for web and phone

- [`preferences.ts`](../../packages/notifications/preferences.ts): plain functions, no screen.
- [`usePreferences.ts`](../../packages/notifications/usePreferences.ts): a **hook**, a function
  that gives a React screen its state. It loads, changes and saves.
- [`Preferences.tsx`](../../apps/web/features/notifications/Preferences.tsx) draws it on the web,
  and [`MobilePreferences.tsx`](../../apps/mobile/features/auth/MobilePreferences.tsx) on the phone.

Web and phone sign in differently, so each passes its own three requests. An `interface` lists
what they must supply:

```ts
export interface PreferencesApi {
  read(): Promise<unknown>;
  save(preferences: NotificationPreferences): Promise<unknown>;
  circles(cursor?: string): Promise<{ items: PreferenceCircle[]; nextCursor?: string }>;
}
```

`unknown` means "we have not checked this yet". `checkPreferences` then refuses an answer with
a missing field. Otherwise a missing `push` could silently become "off".

### A failed load cannot erase anything

```ts
const [settings, setSettings] = useState<LoadedSettings>();
```

`settings` starts as `undefined` and gets a value only after **both** requests succeed. The
screens draw the form only when it exists, and `save` stops without it:

```ts
if (!settings || saving.current) return;
```

`saving` is a **ref**: a value that changes at once. State changes only on the next draw, so
two fast clicks would both see the old state and send two requests.

### An old answer is dropped

`visit.current` counts loads. Each load remembers its own number and compares it after every
`await`. If you left the screen or signed in as somebody else, the numbers differ and the
answer is ignored. The phone also checks `controller.sessionEpoch` after it gets the token, so
one member's choices are never saved with another member's session.

### A muted circle that is not in the list

```ts
const others = preferences.mutedGroupIds.filter(id => id !== circleId);

return { ...preferences, mutedGroupIds: muted ? [...others, circleId] : others };
```

`filter` keeps every id except the one you touched. `...` copies the existing values. The old
form built the list from ticked boxes, so a circle without a box was lost. Now the list starts
from the saved ids, and the screen says "1 muted circle is not in this list. It stays muted."

The loader also follows `nextCursor`, up to 20 pages, so circles on later pages get a box.

## Limits

- **No parent lock for teens.** A teen can change every setting. The team has not decided which
  settings a parent may lock. Decide that first; the check then belongs in the PUT route,
  because hiding a switch does not protect anything.
- **Phones get no notices outside the app.** Nothing sends them yet, and the screen says so. The
  switch there changes *browser* notices. When phone push is built, change that text.
- **Email depends on delivery being connected.** The local app does not start the email worker.
  Sign-in codes ignore this setting.
- **A closed poll still reaches the inbox of a member who muted the circle.**
  [`poll-inbox.ts`](../../services/notifications/src/poll-inbox.ts) does not check mutes. The
  browser notice is stopped. This is why the screen says "most of their updates".
- **The last save wins.** If the web and the phone are both open, the second save replaces the
  first. A version number on the row would be needed to detect it.

## Test it

```bash
pnpm exec vitest run tests/notification-preferences-ui.test.mjs
CU059_TEST_URL=postgres://USER:PASSWORD@127.0.0.1:5432/DB \
pnpm exec vitest run tests/notification-preferences-db.test.ts
```

Expected: 10 and 3 tests pass. Without the variable the database tests are skipped. The screen
tests run the real components with a pretend server and a tiny copy of React's hooks. They do
not open a browser or a phone, so check the look by hand.

| Problem | Look at |
|---|---|
| "Your settings did not load" | Is the Notifications service running, and Groups? Both are needed |
| Changes are gone after leaving the screen | Press **Save settings**; a switch alone saves nothing |
| 404 from the gateway | Its routes are made from `openapi.json`. Create them again and restart |

## Exercise and interview question

Add a "Mute all" button. Which ids must stay in the list even if they have no box?

**Why not send only the changed field?** PUT means "this is the complete new value", which is
simple and safe to repeat. The price is that the screen must load before it can save.
