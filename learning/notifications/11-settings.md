# 11. Notification settings you can read and change

[Previous lesson](10-activity-notices.md) | [Index](README.md)

A member chooses email on or off, browser and phone notices on or off, and which circles are muted.

## Before and after

| Step | Before | Now |
|---|---|---|
| Read the choices | No request existed | `GET /v1/notifications/preferences` |
| Web form | Empty, with a warning and a "Replace all previous settings" box | Shows the saved choices |
| Failed load | Did not matter, the form was always empty | No form, only **Try again** |
| Phone | No screen | **Notifications → Notification settings** |
| When it reads | Never | Each time the member opens the screen |

There is no new table or migration. The database already had the row; nobody could read it.

## Follow one request

Ana has email on and muted two circles: Hikers, and a circle she has since left.

```text
1. Ana opens the screen → GET settings → { email: true, push: false, mutedGroupIds: [left, hikers] }
2.                      → GET circles  → Hikers, Family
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
const settings = held?.api === api ? held : undefined;
```

`held` is the state. It starts as `undefined` and gets a value only after **both** requests
succeed. `?.` reads `api` only if `held` exists. The comparison hides choices from an earlier
session, because a new session brings a new `api`. The
screens draw the form only when it exists, and `save` stops without it:

```ts
if (!settings || locked.current) return;
```

`locked` is a **ref**: a value that changes at once. State changes only on the next draw, so
two fast clicks would both see the old state and send two requests. It is also on during a load.

### Every visit reads again

On the web, [`Workspace.tsx`](../../packages/browser/Workspace.tsx) keeps the Notifications page
in memory while another page is on screen. That keeps the inbox list, but it also means that the
page is created at sign-in, long before Ana opens it. Loading only once would miss a circle that
she joins later. So the workspace tells each page whether it is the visible one, through a
context (see [lesson 01](01-inbox.md)):

```tsx
<WorkspacePageVisible.Provider value={active === name}>
  {pages[name]}
</WorkspacePageVisible.Provider>
```

The hook gets that value and reacts when it changes:

```ts
useEffect(() => {
  if (!visible || saving || !loadDue.current) return;

  loadDue.current = false;
  void load();
}, [api, visible, saving]);
```

React runs an **effect** after drawing, but only if a value in the last list changed. Leaving the
page sets `loadDue` to `true`, so the next visit loads once. If Ana comes back while a save is
still running, the effect stops at `saving`. It runs again when the save ends, and loads then.

The phone needs none of this: it creates the screen when you open it and removes it when you leave.

### Unsaved changes survive a visit elsewhere

Ana turns email off, does not save, and joins Book club on another page. Meanwhile her phone
turned browser and phone notices on. When she returns, `keepChanges` combines three sets of choices:

| | Last confirmed (`stored`) | On her screen (`draft`) | Server now (`fresh`) | Result |
|---|---|---|---|---|
| Email | on | **off** | on | off: she changed it |
| Browser and phone notices | off | off | **on** | on: she did not touch it |

```ts
email: draft.email === stored.email ? fresh.email : draft.email,
```

Muted circles work the same way, one circle at a time. Book club appears in the list, not muted.

If this second load fails, a changed form stays open. An unchanged form is replaced by
**Try again**, because saving old choices could undo a change from the phone.

### An old answer is dropped

`visit.current` counts loads. Each load remembers its own number and compares it after every
`await`. If the screen was closed, a newer load started, or somebody else signed in, the numbers
differ and the answer is ignored. The phone also checks `controller.sessionEpoch` after it gets the token, so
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
- **Phone notices need setup.** One switch covers browser and Android phone notices. Phones get
  them only where Firebase is configured and the member turned them on
  ([lesson 12](12-phone-push-and-links.md)). Real-phone delivery is not tested yet.
- **Email depends on delivery being connected.** The local app does not start the email worker.
  Sign-in codes ignore this setting.
- **A closed poll still reaches the inbox of a member who muted the circle.**
  [`poll-inbox.ts`](../../services/notifications/src/poll-inbox.ts) does not check mutes. The
  browser notice is stopped. This is why the screen says "most of their updates".
- **The last save wins.** Choices are read when the screen opens. If the phone saves while the web
  form is already on screen, saving on the web replaces that. A version number on the row would be
  needed to detect it.

## Test it

```bash
pnpm exec vitest run tests/notification-preferences-ui.test.mjs
CU059_TEST_URL=postgres://USER:PASSWORD@127.0.0.1:5432/DB \
pnpm exec vitest run tests/notification-preferences-db.test.ts
```

Expected: 17 and 3 tests pass. Without the variable the database tests are skipped. The screen
tests run the real components with a pretend server and a tiny copy of React's hooks. They do
not open a browser or a phone, so check the look by hand.

| Problem | Look at |
|---|---|
| "Your settings did not load" | Is the Notifications service running, and Groups? Both are needed |
| Changes are gone after leaving the phone screen or reloading the web page | Press **Save settings**; a switch alone saves nothing |
| 404 from the gateway | Its routes are made from `openapi.json`. Create them again and restart |

## Exercise and interview question

Add a "Mute all" button. Which ids must stay in the list even if they have no box?

**Why not send only the changed field?** PUT means "this is the complete new value", which is
simple and safe to repeat. The price is that the screen must load before it can save.
