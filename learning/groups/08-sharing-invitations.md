# 08 · Share invitations by phone and email

Previous: [Teacher classes and school roster](07-teacher-classes.md) · [Index](README.md) · Next: [Paginated eligible-member RPC](09-eligible-member-list-rpc.md)

Task: CU-140 plus invitation email delivery. Owners can still share links through their own apps. When email delivery is enabled, Groups queues a private email notification and signed-in recipients can accept or decline from My circles.

## Before and after

| Before | Now |
| --- | --- |
| Signed-in owners could only type an email or leave the box blank | Owners can type an email, a phone number with country code, or leave the box blank |
| After creating an invitation, owners had to copy the link manually and paste it into another app | Email shows **Open email app**; phone shows **Open SMS app** and **Open WhatsApp** |
| No hint when only a relative path (`/join#...`) was available | The pre-filled message tells the recipient to paste it into **Invitation link or token** |
| `actor()` kept the original case of a member's email token | `actor()` returns `member.email.toLowerCase()` so mixed-case emails match stored invitations |

Local demo mode (without a signed-in `session`) keeps its previous behavior unchanged, including sending `{ channel: 'phone', phone }` to the local fixture server.

## What `mailto:`, `sms:` and `wa.me` links are

These are standard URLs that ask the user's device to open another app with pre-filled text:

- **`mailto:`** opens the default email app. Example:
  `mailto:ana@example.org?subject=...&body=...`
- **`sms:`** opens the default texting (SMS) app. Example:
  `sms:+919876543210?body=...`
- **`https://wa.me/`** is WhatsApp's click-to-chat web link. It expects the phone number as digits **without** the `+` sign. Example:
  `https://wa.me/919876543210?text=...`

Because the device opens the owner's own app, CircleUp needs no paid email or SMS provider. The owner decides whether to press Send.

## Parsing input and building share links

Helper module: [invite-share.ts](../../packages/groups-ui/invite-share.ts).

```ts
export type InviteTarget =
  | { channel: 'link' }
  | { channel: 'email'; email: string }
  | { channel: 'phone'; phone: string };

export function inviteTarget(value: string): InviteTarget {
  const trimmed = value.trim();

  if (!trimmed) return { channel: 'link' };
  if (trimmed.includes('@')) return { channel: 'email', email: trimmed };

  const phone = trimmed.replace(/[\s().-]/g, '');

  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    throw new Error(
      'Enter an email address, or a phone number with its country code, for example +91 98765 43210.',
    );
  }

  return { channel: 'phone', phone };
}
```

- **TypeScript concept — discriminated union**: `InviteTarget` can be one of three object shapes, each tagged with a literal `channel` value (`'link'`, `'email'`, or `'phone'`). Once code checks `target.channel === 'email'`, TypeScript knows `target.email` exists.
- **Concrete trace**:
  - `'   '` → `{ channel: 'link' }`
  - `'  Ana@Example.org  '` → `{ channel: 'email', email: 'Ana@Example.org' }`
  - `'+91 98765-43210'` → spaces and `-` are removed → `'+919876543210'` → matches `/^\+[1-9]\d{7,14}$/` (a `+`, a non-zero first digit, then 7 to 14 more digits) → `{ channel: 'phone', phone: '+919876543210' }`.
  - `'9876543210'` or `'abc'` → rejected with an error asking for the country code.

Building the share buttons:

```ts
export function inviteShares(
  target: InviteTarget,
  link: string,
  groupName: string,
): { label: string; url: string }[] {
  if (target.channel === 'link') return [];

  const hint = /^https?:\/\//i.test(link)
    ? ''
    : ' Open CircleUp and paste this into "Invitation link or token".';

  const message =
    `Join my circle "${groupName}" on CircleUp: ${link}\nThis invitation lasts 24 hours.` + hint;

  if (target.channel === 'email') {
    const recipient = encodeURIComponent(target.email).replace(/%40/g, '@');
    const subject = encodeURIComponent(`Join "${groupName}" on CircleUp`);

    return [
      {
        label: 'Open email app',
        url: `mailto:${recipient}?subject=${subject}&body=${encodeURIComponent(message)}`,
      },
    ];
  }

  return [
    {
      label: 'Open SMS app',
      url: `sms:${target.phone}?body=${encodeURIComponent(message)}`,
    },
    {
      label: 'Open WhatsApp',
      url: `https://wa.me/${target.phone.slice(1)}?text=${encodeURIComponent(message)}`,
    },
  ];
}
```

- `target.phone.slice(1)` drops the first character (`+`) because `wa.me` expects digits only.
- When `webOrigin` is not configured, `inviteLink` returns a path such as `/join#abc...`. Because `/join#abc...` does not start with `http://` or `https://`, `hint` adds the paste instruction so the recipient still knows how to redeem it.

### Why `encodeURIComponent` is needed

In a URL query string, characters like `&`, `?`, `#`, spaces and line breaks have special meaning. `encodeURIComponent` escapes them so the message arrives intact.

Concrete example: suppose the circle is named `R&D + Friends`.
- Without encoding: `...text=Join my circle "R&D + Friends" on CircleUp` — the `&` splits the URL into a new parameter named `D + Friends`, cutting off the rest of the message, and `+` can be decoded as a space.
- With `encodeURIComponent`: `&` becomes `%26`, `+` becomes `%2B`, spaces become `%20` and `\n` becomes `%0A`. When the receiving app (or `new URL(url).searchParams`) decodes it, the exact text `R&D + Friends` comes back.
- For `mailto:`, we run `.replace(/%40/g, '@')` on the recipient address only so `ana@example.org` stays readable to email apps.

## Why phone invites are open links, while email invites are bound

In [Groups.tsx](../../packages/groups-ui/Groups.tsx):

```ts
const target = inviteTarget(contact);

// Members have no verified phone number, so the server could not match one.
// Anyone holding that link can use it until it expires.
const payload =
  target.channel === 'email' ? target : { channel: 'link' as const };

const invite = await api('/' + id + '/invites', 'POST', payload);
```

- **Email (`{ channel: 'email', email }`)**: signed-in members have a verified email address on their login token, so the Groups server stores the lower-cased email in `group_invites.recipient` and refuses anyone else (`403`).
- **Phone (`{ channel: 'link' }`)**: members have **no verified phone number**, so the server could never match a phone-bound invite to a signed-in account. The UI therefore asks the server for a **link** invitation (`channel: 'link'`). Anyone holding that link can use it until it expires.
- The `as const` assertion tells TypeScript the literal type is `'link'`, not the wider type `string`.

After creation, `Groups.tsx` saves `{ groupId: id, links }` in React state and renders one `<Button>` per share only when `openUrl` is passed and `inviteShare?.groupId === id`. It clears that state whenever the owner edits the contact box, switches circles, or starts creating another invitation.

## Opening links on web and mobile

`Groups.tsx` accepts an optional prop `openUrl?: (url: string) => void` (the `?` means callers may omit it, which local demo mode does). Each platform decides how to open URLs:

- **Web** — [RealtimeMemberApp.tsx](../../apps/web/RealtimeMemberApp.tsx):
  ```ts
  function openUrl(url: string) {
    if (url.startsWith('https://')) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }

    if (url.startsWith('mailto:') || url.startsWith('sms:')) {
      location.assign(url);
    }
  }
  ```
  `window.open(..., '_blank', 'noopener,noreferrer')` opens WhatsApp in a separate tab without giving that tab access to CircleUp's window. `location.assign` hands `mailto:` and `sms:` links to the device's mail or SMS handler while keeping the CircleUp page open.

- **Mobile** — [openUrl.ts](../../apps/mobile/openUrl.ts), imported by [ConnectedGroups.tsx](../../apps/mobile/features/shell/ConnectedGroups.tsx) and [RealtimeMemberApp.tsx](../../apps/mobile/RealtimeMemberApp.tsx):
  ```ts
  export function openUrl(url: string) {
    void Linking.openURL(url).catch(() => {
      Alert.alert('Could not open the app', 'Copy the invitation link instead.');
    });
  }
  ```
  React Native's `Linking.openURL` returns a promise that rejects when no app can handle the URL (for example, WhatsApp is not installed or an emulator has no SMS app). Catching it shows a clear alert instead of an unhandled rejection.

## The email upper/lower case bug and its fix

Invitations save email recipients in lower case (`email.toLowerCase()` when inserting into `group_invites`), but member login tokens keep the original case. A member signed in as `Ana@Example.org` therefore failed the comparison `i.recipient !== u.email` and could not preview or accept an invitation sent to `ana@example.org`.

Fix in [actions.ts](../../services/groups/src/actions.ts) inside `actor()`:

```ts
return {
  id: member.userId,
  // Invitations store email recipients in lower case, so match the same case here.
  email: member.email.toLowerCase(),
  phone: undefined,
  age: undefined,
  admin: false,
};
```

## Limits and planned replacement

- Invitations expire after **24 hours** (the existing `group_invites` rule).
- Configured email delivery sends a link-free invitation email; the recipient signs in to review the invitation.
- **Phone invitations are bearer links**: anyone holding the link can use it until it expires.
- **WhatsApp** must be installed on the device, or the recipient/owner must use WhatsApp Web.
- **Still planned**: phone-number verification and SMS delivery are separate work. They are not part of invitation email delivery.


## Email delivery and the signed-in inbox

Groups queues an email only after it has saved the invite. The helper records the queue timestamp and writes an outbox event containing identifiers and the channel:

~~~ts
const event = {
  type: 'invite.created',
  data: { groupId, inviteId, channel: 'email' },
};
await db.query('INSERT INTO group_event_outbox(id,payload) VALUES($1,$2)', [event.id, event]);
~~~

queueInviteEmail() writes this event in the same transaction as the invite. It serializes address-limit checks with a transaction advisory lock, marks the queued timestamp, and applies the daily per-circle and per-address limits. The email address and invite token never enter the outbox.

Notifications uses its mTLS certificate to call Groups GetInviteEmail(inviteId) immediately before sending. Groups returns an address only while the email invite is open, unexpired and its circle is enabled. The text tells the recipient to sign in; it contains no bearer link. The existing delivery receipt and provider key based on the invite id make stream redelivery safe across worker restarts. A missing or closed invite resolves to no letter and is suppressed.

After login, the route derives the recipient from the verified session email. Its list query uses that address and excludes closed circles, expired invites and active members. The answer route locks the circle and invite, checks the email again, then calls the same age eligibility, seat and parent-approval logic used by link acceptance. Repeating the same answer is safe; another person’s invite returns not found.

The member screen mounts [MyInvites](../../packages/groups-ui/MyInvites.tsx) on both web and mobile through the shared Groups screen. It reloads when the screen refreshes and offers Accept and Decline. Owners still receive the private link and can share it themselves.
## Practice

Unit tests are in [invite-share.test.ts](../../tests/invite-share.test.ts) and [groups-actor-email.test.ts](../../tests/groups-actor-email.test.ts).

Exercise: Look at `inviteShares()` in [invite-share.ts](../../packages/groups-ui/invite-share.ts). If you added a **Copy link** fallback button or changed the invitation expiry text from 24 hours to 48 hours, which lines in `invite-share.ts` and `tests/invite-share.test.ts` would you update?

Interview questions:
1. Why must we use `encodeURIComponent` when putting a circle name like `R&D + Friends` into a `mailto:` or `https://wa.me/` URL?
2. Why does a signed-in owner typing a phone number create a `{ channel: 'link' }` invitation on the server instead of `{ channel: 'phone' }`?
