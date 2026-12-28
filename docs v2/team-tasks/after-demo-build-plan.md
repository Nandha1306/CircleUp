# How to build the remaining features after the demo

**For:** the CircleUp developers · **Written:** 27 December 2026, from `release` at `9110cde`

This remains a proposal for features not yet started. Feature 5, Invitation emails, is implemented on the feat/invitation-emails worktree; its source and learning guide are linked below. The owners come from the [pending tasks](pending-tasks.md). File, route and event names marked **new** are suggestions for the remaining features.

## Suggested order

| Order | Feature | Owner | Blocked by |
|---|---|---|---|
| 1 | [Edit or cancel an event](#1-edit-or-cancel-an-event) | Niviya | Nothing |
| 2 | [Photo reports for admins](#2-photo-reports-for-admins) | Mohan | Nothing |
| 3 | [Rule history for expenses, events and calls](#3-rule-history-for-expenses-events-and-calls) | Niviya | Nothing |
| 4 | [Phone notification settings](#4-phone-notification-settings) | Niviya | Nothing |
| 5 | [Invitation emails](#5-invitation-emails) | Pavi | Brevo key and sender address |
| 6 | [Open an invite in the phone app](#6-open-an-invite-in-the-phone-app) | Niviya | A web address, for normal links |
| 7 | [Phone push and ringtone](#7-phone-push-and-ringtone) | Niviya | A Firebase project |
| 8 | [Circles in an organization](#8-circles-in-an-organization) | Niviya | A decision on who may do it |
| 9 | [Admin dashboard](#9-admin-dashboard) | Niviya | Nothing |
| 10 | [Turning 18 and changing a parent](#10-turning-18-and-changing-a-parent) | Nandha | Nothing |
| 11 | [Phone number invites](#11-phone-number-invites) | Pavi | A decision to pay for SMS |
| 12 | [iPhone app](#12-iphone-app) | Mohan | A Mac and an Apple Developer account |

Hosting and the load test have their own list in [pending tasks, part 4](pending-tasks.md#4-hosting-and-operations-devops).

## Rules for every feature

1. Branch from `release`, one feature per branch, with a pull request to `release`.
2. Change the database with a new migration file. Never edit an old one.
3. Update `docs v2/openapi.json` for a new route and `docs v2/valkey-events.schema.json` for a new event. `pnpm contracts` checks them.
4. Check permission on the server. Hiding a button is not enough.
5. Send an `Idempotency-Key` with every write, so a retry does not repeat it.
6. Add tests, update the matching lesson in `learning/`, and run `pnpm check`.

## 1. Edit or cancel an event

**Today:** [repository.ts](../../services/events/src/repository.ts) can create an event and save
replies. Reminders are stored in `event_reminder_schedule` when the event is created.

**Build**

1. New migration: add `cancelled_at timestamptz`, `cancelled_by uuid` and `version integer NOT NULL DEFAULT 1` to `events`. Include the retry records in the same design, because `event_idempotency` covers only creating.
2. **New** routes in [routes.ts](../../services/events/src/routes.ts): `PUT /v1/groups/:groupId/events/:eventId` and `POST /v1/groups/:groupId/events/:eventId/cancel`.
3. In one transaction, lock the event with `SELECT … FOR UPDATE`, check that the person is the organizer or circle owner, and compare `version`. Answer 409 if someone else changed it first.
4. When the time or reminders change, delete the reminders that are not sent yet and add new ones. On cancel, only delete them. Keep the event, so members see "Cancelled".
5. **New** events `event.updated` and `event.cancelled` through the existing outbox. Notifications turns them into inbox rows for the other members.
6. Add **Edit** and **Cancel event** (with a confirm step) to [useEvents.ts](../../packages/events-ui/useEvents.ts), then to the web and phone screens. Refuse replies, calls and announcements for a cancelled event.

**Done when:** a member who is not the organizer or owner gets 403, an old reminder is never
sent after a time change, two people editing at once cannot overwrite each other, and a retry changes nothing.

**Decide first:** do replies stay when the time changes? Suggestion: keep them and send a notice.

## 2. Photo reports for admins

**Today:** `removeByAdmin` in [deletions.ts](../../services/media/src/deletions.ts) removes a photo. The admin
cannot see it, the Audit page does not show the removal, and the report stays open.

**Build**

1. **New** Media route for a short-lived preview of a reported photo. Allow it only with the global reports permission and only while a report for that photo is open. Send `Cache-Control: no-store`.
2. Record each preview and each removal: who, which photo, when and why. Write the removal record in the same transaction as the removal.
3. Media and Admin have separate databases, so publish a **new** `photo.removed_by_admin` event. The Admin service saves it once in `admin_audit`, using the event id to skip repeats, and resolves the matching report.
4. On the [reports page](../../apps/admin/features/reports), add **Show photo**, hidden until pressed.

**Done when:** an admin without the permission gets 403, a removed photo cannot be previewed,
and one removal makes exactly one audit row and closes the report.

## 3. Rule history for expenses, events and calls

**Today:** [Editor.tsx](../../apps/admin/features/policies/Editor.tsx) hides history for these three. Events
already saves its changes in `events_policy_audit`, but has no route to read them.

**Build**

1. Copy the history and restore pattern from [groups/policies.ts](../../services/groups/src/policies.ts).
2. Events: add the read route over the existing table. Expenses and Calls: check which change records exist, and add a table in a migration if one is missing.
3. Restoring must save the old values as a **new** version with a reason. Never delete history.
4. Remove the three names from the condition in `Editor.tsx`.

**Done when:** all three pages list changes, restore works, and an admin limited to one region cannot
read another region's history.

## 4. Phone notification settings

**Today:** the server already saves choices with `PUT /v1/notifications/preferences`. The web form
says "Current settings cannot be retrieved", so it starts empty.

**Build**

1. **New** `GET /v1/notifications/preferences` in [routes.ts](../../services/notifications/src/routes.ts), for the signed-in member only. Return the defaults when no row exists.
2. Fill the [web form](../../apps/web/features/notifications/Preferences.tsx) with the current choices, and remove the warning and the "replace all" box.
3. Move the shared logic to a package, then add the phone screen.
4. Parent lock: store which settings a parent locked. When a teen saves, Notifications checks the lock on the server and answers 403 if it is locked.

**Done when:** web and phone show the same choices, and a teen cannot change a locked one even by
calling the API directly.

**Decide first:** which settings may a parent lock?

## 5. Invitation emails

**Status:** Implemented on feat/invitation-emails; see [Groups invitation flow](../../learning/groups/08-sharing-invitations.md) and [Notifications email delivery](../../learning/notifications/11-invitation-email-delivery.md). Brevo credentials and sender configuration remain deployment requirements.

**Implemented:** Groups publishes a token-free invite.created event and Notifications privately resolves current invite details over mTLS. The recipient signs in to see the invitation, so no service needs to rebuild a private link.

The implemented flow is documented in [Groups invitation flow](../../learning/groups/08-sharing-invitations.md) and [Notifications email delivery](../../learning/notifications/11-invitation-email-delivery.md). It writes an id-only outbox event in the invite transaction, uses an authorized Groups mTLS RPC for just-in-time address lookup, sends through the existing Brevo delivery path, and lets the verified recipient accept or decline in My circles with the existing age and parent checks. Per-circle and per-address daily caps report queued, limited or off to the owner. The event receipt and provider delivery key make retries idempotent.

Brevo credentials, sender-domain setup and the public HTTPS member origin remain deployment requirements.
## 6. Open an invite in the phone app

**Today:** the web reads the token from `/join#token` with `takeInvite` in
[Workspace.tsx](../../packages/browser/Workspace.tsx). The phone needs the link pasted.

**Build**

1. Add `"scheme": "circleup"` to [app.json](../../apps/mobile/app.json) and handle `circleup://join#token` when the app starts and while it is open.
2. Accept only the exact `join` path. Show the circle name and wait for **Accept**. Never join automatically.
3. If the person is signed out, keep the token in memory until sign-in, then clear it.
4. When we have a web address, add Android App Links and the `assetlinks.json` file, so normal `https` links open the app.

**Done when:** the link works with the app closed, open and signed out, and a broken link shows a
clear message. Opening it needs a new app build.

## 7. Phone push and ringtone

**Today:** `notification_devices` already allows `android` and `ios`. Only browser push is sent, by
[browser-push.ts](../../services/notifications/src/browser-push.ts). The phone vibrates while the app is open.

**Build push first**

1. Create the Firebase project. Keep its server key in the secret store, never in Git or the app.
2. In the app, ask for permission after a button press, get the device token, and save it with the existing devices route. Remove it at sign-out.
3. Add a phone sender beside the browser sender. Claim rows for each device type separately, so one sender does not use up the other's notices. Delete a token when Firebase says it is gone.
4. Send no names or details in the message. The app loads them after it opens.

**Then ringing**

1. Notifications reads the existing call events and sends a high-priority message to members who may answer. Leave out the caller, blocked people and muted circles.
2. The app shows a full-screen call notice with **Answer** and **Decline**, and a ringtone. Stop when `ringsUntil` passes or the call changes.
3. Before joining, always ask the server whether the call is still open.

**Done when:** a locked phone rings within 5 seconds, stops when someone answers on another device,
and never rings after sign-out. Test on at least two phone brands, because battery settings differ.

## 8. Circles in an organization

**Today:** `groups.organization_id` exists and the rules already use it. No route sets it.

**Build**

1. **New** admin route to set or clear a circle's organization. Write an audit row and raise `membership_revision`, so other services reload the rules.
2. Check that the organization exists and is in the same region. The names live in the Admin service, so Groups must ask it through an RPC.
3. Show the effect before saving, for example "this circle has 25 members and the new limit is 20".
4. Add the control to the [groups page](../../apps/admin/features/groups). Then add the student list, with only the fields an admin needs.

**Done when:** the organization's rules apply to the circle straight away, and an admin of another
region gets 403.

**Decide first:** may an existing circle move, and what happens to members over the new limit?

## 9. Admin dashboard

**Build**

1. One small totals route in each service: members in Identity, circles by status in Groups, open reports in Admin, and calls today in Calls. Return numbers only.
2. The admin page loads each card separately. If one service is down, only its card shows an error.
3. Follow the admin's regions, and hide totals that are very small, so they do not point to one person.

**Done when:** the numbers match a database count, and one stopped service does not break the page.

## 10. Turning 18 and changing a parent

**Today:** adult rules apply on the 18th birthday. A parent link can be removed. Routes are in
[guardians/routes.ts](../../services/identity/src/guardians/routes.ts).

**Build**

1. **You are now 18:** a daily job finds members who turned 18 and publishes a **new** `member.became_adult` event once. Notifications adds the inbox message. Store that it was sent. *Built on branch `feat/turning-18-notice`, awaiting merge; see the [lesson](../../learning/services/identity/19-turning-18.md).*
2. **Change a parent:** the teen names the new parent, and the old link stays until the new parent accepts. In one transaction, end the old link and start the new one.
3. After the switch, every circle and location permission from the old parent ends. The new parent must allow them again.

**Done when:** the teen is never without a parent during the switch, the old parent loses access at
once, and birthdays on 29 February work.

**Decide first:** must the old parent agree to the change?

## 11. Phone number invites

**Today:** `group_invites` allows `phone`, but Identity has no verified phone numbers.

**Build**

1. Identity: store a phone number in one international format, and verify it with a code, using the same limits as [email codes](../../services/identity/src/otp-rules.ts).
2. One verified number belongs to one account. Decide what happens when a number changes owner.
3. Groups: match a phone invite only to a verified number. Never trust a number typed by the member.
4. Add an SMS sender with a daily spending limit.

**Done when:** an unverified number cannot accept, and repeated requests cannot run up the bill.

## 12. iPhone app

**Build**

1. Make the first build on a Mac or a cloud build service. Agree on the final app id before publishing, because the current `com.anonymous.circleup` is only for tests.
2. Test sign-in, photos, calls and location. Background location is off for iPhone in `app.json`, so say clearly that sharing stops when the app closes.
3. Add Apple push after feature 7, then share test builds through TestFlight.

**Done when:** the full journey passes on a real iPhone and one Android phone in the same circle.
