# Niviya: chat switch, hidden tabs, parent lock, web design

Read [the shared plan](README.md) first. Your past work here: Events, Notifications, admin rules, web and admin screens, acceptance tests.

**Start V3 tonight. It does not need Nandha's branch.** Switch to V1 when the branch is pushed.

## V1. Chat: admin on/off switch (Wednesday morning)

**Today:** chat is always on.

**Goal:** an admin turns chat off for everyone, a region or an organization.

1. Migration `017` in Groups: add `chatEnabled: true` to every row of `group_scoped_policy`.
2. In [policies.ts](../../services/groups/src/policies.ts), `valuesOf` accepts exactly four values today. Add `chatEnabled` as the fifth.
   **Careful:** old history rows have only four values. Restoring one must treat chat as on, not fail.
3. In [messages.ts](../../services/groups/src/messages.ts), refuse reading, sending and deleting with 403 and a clear code when chat is off. Keep the messages: they return when chat is on again.
4. Add `GET /v1/groups/{groupId}/messages/availability` that answers `{ "enabled": true }`, like [the one in Calls](../../services/calls/src/routes.ts). V2 uses it.
5. Add the switch to the admin's Groups rules in [Rules.tsx](../../apps/admin/features/policies/Rules.tsx) and [Editor.tsx](../../apps/admin/features/policies/Editor.tsx).
6. In [useChat.ts](../../packages/chat-ui/useChat.ts), `chatProblem` explains every 403 as a delete problem. Add a sentence for "chat is off".

**Test:** global, region and organization; off then on keeps the messages; restoring an old version works.

## V2. Hide tabs of features that are off (Wednesday afternoon)

**Today:** the server can say whether a feature is on, but no screen asks. Members see a tab and then an error.

1. The routes exist for calls, events, expenses, location and photos. V1 adds chat. You can build V2 before V1 is merged: a missing route counts as "keep the tab". Search for `/availability` in `services`.
2. Write **one** shared helper in `packages` that asks all six.
3. Hide the tab in [CircleLayout.tsx](../../apps/web/features/CircleLayout.tsx) and [PhoneCircleLayout.tsx](../../apps/mobile/features/shell/PhoneCircleLayout.tsx), and hide the Call button.
4. Hide a tab only when the answer is a clear "off". If the request fails, keep the tab: a network problem must not remove features.
5. If the open tab is turned off, go back to the Circle tab.

**Test:** on, off, a failed request, and turning off the tab you are looking at.

## V3. Parent lock on a teen's notices (tonight, then Wednesday night)

**Rule:** a parent may lock email and push notices **on**. Muting a circle stays the teen's choice.

1. Migration `009` in Notifications: store the lock with the teen, the parent and the date.
2. Add a parent route to lock and unlock. Ask Identity with `CheckGuardian` ([internal.proto](../internal.proto)) that this is really their child. It answers yes only for an approved link and a child under 18.
3. When a locked teen saves "off", refuse with a clear message. The check is on the server, not only in the screen.
4. The lock stops counting when the link ends or the teen turns 18. Ask Identity again instead of trusting the saved row.
5. Add the parent's switch to [Family.tsx](../../packages/groups-ui/Family.tsx). Show the teen "Locked by your parent" in the settings on web and in [MobilePreferences.tsx](../../apps/mobile/features/auth/MobilePreferences.tsx).

**Test:** a stranger cannot lock, a teen cannot unlock, and the lock ends with the link.

## V4. Finish the new design on web and admin, and accessibility (to Thursday 12:00)

Use the existing [web theme](../../apps/web/theme.css) and [admin theme](../../apps/admin/theme.css). Change only the look, not how it works.

**You do not need the design file.** The finished circle page and the two theme files are the model.

These were not changed by the redesign, or still use old colours. Found by comparing files, not by looking at the app. The themes already style much of them, so some may already look right:

- [ ] Web, old colours: [group-chat.css](../../apps/web/features/group-chat.css), [group-events.css](../../apps/web/features/group-events.css), [group-polls.css](../../apps/web/features/group-polls.css), [calls.css](../../packages/calls-ui/calls.css)
- [ ] Web profile and settings: [MemberProfile.tsx](../../apps/web/features/MemberProfile.tsx), [Preferences.tsx](../../apps/web/features/notifications/Preferences.tsx)
- [ ] Web family and classes: [Family.tsx](../../packages/groups-ui/Family.tsx), [Classes.tsx](../../packages/groups-ui/Classes.tsx), [guardians.tsx](../../packages/member-ui/guardians.tsx)
- [ ] Web sign-in: [SignIn.tsx](../../packages/member-ui/SignIn.tsx)
- [ ] Admin: [Dashboard](../../apps/admin/features/dashboard/Dashboard.tsx), [Organizations](../../apps/admin/features/organizations/Organizations.tsx), [Places](../../apps/admin/features/places/Places.tsx), [Teachers](../../apps/admin/features/teachers/Teachers.tsx)

Then check web and admin:

- [ ] Every main journey works with the keyboard only, and you can see where the focus is
- [ ] A screen reader reads the tabs, buttons, errors and new chat messages
- [ ] Text is readable on every background, and nothing is cut off at phone width

## Fixes found in the code scan (29 December)

Found by reading the code; nobody has reproduced them in the running app. Do **Must** items first.

- [ ] **F14. Must. New events and polls hide behind old ones** after 25 of them. Show newest polls first and upcoming events first: [repository.ts](../../services/events/src/repository.ts), [polls.ts](../../services/events/src/polls.ts). Decide whether past events need their own view.
- [ ] **F15. Must. Notifications opens empty** with a "Load inbox" button (web and phone). Load on opening: [Inbox.tsx](../../apps/web/features/notifications/Inbox.tsx), [MobileInbox.tsx](../../apps/mobile/features/auth/MobileInbox.tsx). Update the tests that click the button.
- [ ] **F16. Must. A notification setup block sits above every phone screen.** Show it only in Notification settings, but keep the component mounted: [PhoneNotifications.tsx](../../apps/mobile/features/notifications/PhoneNotifications.tsx).
- [x] [#218](https://github.com/Nandha1306/CircleUp/pull/218) **F17. If time. Some admin pages stay blank until "Load"** (Teachers, Places, Organizations, Audit). Load on first visit with [useFirstVisit.ts](../../apps/admin/features/useFirstVisit.ts).
- [x] [#218](https://github.com/Nandha1306/CircleUp/pull/218) **F18. If time. Admin group actions seem to do nothing,** because the confirm form opens off screen. Focus it: [Groups.tsx](../../apps/admin/features/groups/Groups.tsx).
- [x] [#219](https://github.com/Nandha1306/CircleUp/pull/219) **F19. If time. Event and poll errors show off screen** on the phone. Repeat the error above the button: [GroupEvents.tsx](../../apps/mobile/features/GroupEvents.tsx), [GroupPolls.tsx](../../apps/mobile/features/GroupPolls.tsx).

**Finished when:** each fix has a test or a written hand check.

## Hand tests (Thursday afternoon)

You test polls, school features, safety and the admin site.

- [ ] US-004 Student activation
- [ ] US-005 Teacher onboarding
- [ ] US-011 Teacher dashboard
- [ ] US-019 School circle from a list of emails
- [ ] US-044 Recommended places
- [ ] US-045 Create a place poll
- [ ] US-046 Vote and change the vote
- [ ] US-047 Close a poll (winner, tie, no votes) and create the event
- [ ] US-049 Report and block, including one chat message
- [ ] US-055 Handle reports
- [ ] US-056 Organizations
- [ ] US-057 Add recommended places
- [ ] US-058 Audit log and dashboard
- [ ] Android notices arrive on a real phone, with Pavi's Firebase project
