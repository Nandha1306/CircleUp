# 09. Browser push: a notice outside the app

[Previous lesson](08-brevo-email.md) | [Index](README.md) | [Next lesson](10-activity-notices.md)

## Before and after

| Step | Before | Now |
|---|---|---|
| Inbox screen | "Register browser" never worked, because nothing created a subscription | "Turn on notifications in this browser" asks permission and subscribes |
| New inbox row | Visible only when you open CircleUp | Each browser of that member shows a notice |
| Notice text | None | Always "You have a new notification." |
| Sign out | Nothing | This browser stops getting that member's notices |

Phones are not included. Android notices need a Firebase project and a new app build.

## Who talks to whom

```text
1. Browser  → asks Google, Mozilla, Microsoft or Apple for a private address
2. Browser  → gives that address to Notifications
3. New inbox row
4. Worker   → sends an empty message to the address
5. Google   → wakes the browser, even if CircleUp is closed
6. sw.js    → shows the notice
```

A **subscription** is that address. A **service worker** is a small script that the
browser keeps and can start without an open page. Ours is
[`sw.js`](../../apps/web/public/sw.js).

## Why the message is empty

The message travels through another company. An empty message tells it nothing about
circles, places or names. It also needs no encryption code. The details stay in the
inbox, behind sign-in.

## Proving who we are

Push services want to know that a message comes from the app that the member said yes
to. This standard is called VAPID. We have a **private key** that only the server
knows, and a **public key** that browsers receive when they subscribe. The server
signs each request, in [`browser-push.ts`](../../services/notifications/src/browser-push.ts):

```ts
const text = encode({ typ: 'JWT', alg: 'ES256' }) + '.' + encode({
  aud: new URL(endpoint).origin,
  exp: Math.floor(Date.now() / 1000) + 3600,
  sub: this.subject,
});
const signature = sign('sha256', Buffer.from(text), { key: this.key, dsaEncoding: 'ieee-p1363' });
```

- `aud` (audience) says which push service it is for, so another one cannot reuse it.
- `exp` (expires) is one hour from now, in seconds. `Date.now()` gives milliseconds.
- `ieee-p1363` is the short signature format that this standard needs. Node uses a
  different format by default, and push services refuse that one.

## Why the address is checked

The server sends a request to an address that came from a browser. Somebody could
register `https://localhost/admin` and make our server call it. This attack is called
**SSRF** (server-side request forgery). So only real push services are allowed:

```ts
return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
  pushHosts.test(url.hostname);
```

`!` means "not". The check runs when a browser registers **and** before each send,
because older rows were saved without it.

## Sending at most once

[Migration 007](../../services/notifications/migrations/007_browser_push.sql) adds
`push_due`. Existing rows get `false`, so nobody is flooded after the upgrade. New
rows get `true`.

The worker first sets `push_due=false` and then sends. If it crashes in between, that
notice is lost. The other order could repeat it forever. Losing one is fine, because
the inbox still has the row.

One query then leaves out:

- rows that were already read, or are older than 10 minutes,
- members who switched push off,
- muted circles.

Two rows for Ana in the same second give one notice per browser, not two.

| Answer from the push service | What we do |
|---|---|
| 201 | Sent |
| 404 or 410 | The browser unsubscribed: delete its row |
| Anything else, or no answer in 5 seconds | Keep the browser and do not retry |

## Settings

| Name | Meaning |
|---|---|
| `WEB_PUSH_PRIVATE_KEY` | 32 random bytes in base64url. Keep it secret |
| `WEB_PUSH_SUBJECT` | A contact address, such as `mailto:admin@example.test` |

The API and the worker need the same key. Without a key, the API answers
`{"publicKey": null}` and the screen says that notices are not set up. A changed key
stops all existing subscriptions, and members must turn notices on again.

`pnpm local:up` makes a key once and keeps it in `.tmp/local-app/web-push-key`. Other
environments run the worker with `pnpm notifications:push`.

## Try it

1. Run `pnpm local:up`, open the member app in Chrome and sign in as Pavi.
2. Open Notifications and press **Turn on notifications in this browser**. Allow it.
3. In another browser, sign in as Nandha and do something that reaches Pavi's inbox,
   such as closing a poll.
4. The notice appears within a few seconds. Click it to come back to CircleUp.

The computer needs internet access, because the message goes through the browser's
own company.

| Problem | Look at |
|---|---|
| "Notifications are blocked" | The icon left of the address, then Notifications, then Allow |
| "This browser refused notifications here" | A private window, or Brave without Google push |
| Turned on, but no notice | Windows Focus or Do not disturb, and the member's Push setting |

## Limits

- If a session ends without **Sign out**, notices for that member can still appear in
  that browser. They contain no details.
- Incoming calls ring only while CircleUp is open.
- At most 10 browsers per member.

## Checked

The database tests in [`browser-push.test.ts`](../../tests/browser-push.test.ts) run in
CI with an invented push service. One manual run used real Chrome and Google: the
notice appeared, and after unsubscribing Google answered 410.

## Exercise

Change the rule so that a notice older than 2 minutes is not sent. Which test would
you add?

## Interview question

**Why claim the row before sending?** Because sending and saving cannot happen in one
step. You must choose between "maybe lost" and "maybe repeated". Here lost is better.
