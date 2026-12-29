# Nandha: publish, live chat marks, parent swap

Read [the shared plan](README.md) first. Your past work here: Identity, parent links, Realtime, Calls, reports and bringing everyone's work together.

**Push the branch before anything else.** Most tasks can start once it is pushed. They do not need it merged.

## N1. Publish the newest work (tonight)

- [ ] Pause the design work that is open now. Mohan and Niviya have a list of screens in [M3](mohan.md) and [V4](niviya.md). Send them the design file if you have one.
- [ ] Do not commit `local.log`.
- [ ] Commit by area: chat, notices, design, staging workers, load test, documents.
- [ ] **Push the branch tonight, even if a check is still red.** Tell the group its name.
- [ ] Then fix the chat step in [release-member-integration.test.ts](../../tests/release-member-integration.test.ts).
  **Likely cause, not yet proven:** after pressing Enter, the test looks for the text "Hello from the browser" anywhere in the chat. The message box can hold that same text, so the test may continue before the message is saved.
  **Try:** look for the text only inside the message list: `chat.getByRole('log', { name: 'Messages' })`.
- [ ] Run `pnpm check` and `pnpm integration:verify`, then open the pull request to `release`.
- [x] [#162](https://github.com/Nandha1306/CircleUp/pull/162) is merged (29 December). Its changes are also in this branch.

**Finished when:** it is merged to `release` with green CI, including all ten Docker images, and you told the group.

## N3. Swap one parent for another (Wednesday)

**Today:** the old parent must be removed before a new one is added, so the teen loses access in between.

**Goal:** the old link keeps working until the new parent accepts. Then both changes happen together.

1. Migration `011` in Identity: let a pending link point to the link it replaces.
2. In [guardians/service.ts](../../services/identity/src/guardians/service.ts), `request` accepts the link to replace. `answer` approves the new link and ends the old one in **one** transaction.
3. If the new parent declines, nothing changes for the old one.
4. Add the button in [guardians.tsx](../../packages/member-ui/guardians.tsx) and the phone's [MemberParentLinks.tsx](../../apps/mobile/features/shell/MemberParentLinks.tsx).

**Test:** accept, decline, the same request twice, and someone trying to replace a link that is not theirs. Extend [identity-guardians-db.test.ts](../../tests/identity-guardians-db.test.ts).

**Finished when:** the teen stays signed in during the whole swap.

## N2. Chat: typing and read marks (Wednesday afternoon to Thursday 12:00)

Do not wait for Mohan's M2. Use the [agreed chat format](README.md#agreed-chat-format).

**Goal:** members see "Pavi is typing…" and "Seen by 3".

1. Migration `019` in Groups: one table for the last message each member read, one for who is typing and until when.
2. New file beside [messages.ts](../../services/groups/src/messages.ts) with two routes: mark as read, and "I am typing". Check membership first, as the other chat routes do.
3. Send the existing `chat.changed` event. Return the names and read marks with the newest page of messages.
4. The app reports typing at most once every 5 seconds, and it expires after about 8 seconds. Mark as read only when the chat tab is visible. A read mark never moves backwards.
5. Add the read marks to "Download my data" ([export.ts](../../services/groups/src/export.ts)) and account deletion ([erasure.ts](../../services/groups/src/erasure.ts)).

**Known limit:** each typing report makes open chats load again. That is fine for our circle sizes. Mark it with a `shortcut:` comment.

**Test:** a non-member is refused, blocked people do not appear, typing disappears by itself.

## Fixes found in the code scan (29 December)

Found by reading the code; nobody has reproduced them in the running app. Do **Must** items first.

- [ ] **F1. Must. Chat opens at the oldest message** (web). The list scrolls while the tab is still hidden. Scroll again when it becomes visible: [GroupChat.tsx](../../apps/web/features/GroupChat.tsx). Fix it inside N1.
- [ ] **F2. Must. Home never reloads.** A new circle does not appear until the page is refreshed. Load again when Home becomes visible: [RealtimeMemberApp.tsx](../../apps/web/RealtimeMemberApp.tsx).
- [ ] **F3. If time. "End for everyone" acts on one click.** Ask first: [Calls.tsx](../../packages/calls-ui/Calls.tsx). Update the call tests that click it once.

**Finished when:** each fix has a test or a written hand check.

## Hand tests (Thursday afternoon)

You test Mohan's area, with two accounts, on web and phone.

- [ ] US-025 Upload photos, including a 10 MB one
- [ ] US-026 Browse and download
- [ ] US-027 Folders and cover
- [ ] US-028 Delete and report a photo
- [ ] US-029 Add an expense: equal, exact amounts and percentages
- [ ] US-030 Balances
- [ ] US-031 Settle up
- [ ] US-032 Edit and delete an expense
- [ ] US-033 Parent payment request
- [ ] US-034 Teacher split
- [ ] US-035 Payment reminder
- [ ] A sign-in code reaches a real email address (with Pavi)

## Final check (Thursday 13:00, after the last merge)

- [ ] `pnpm check` and `pnpm integration:verify` pass on `release`.
- [ ] Tell our DevOps teammate which commit to deploy. All services go together: see [Staging](../12-staging.md).
- [ ] Update [Status and next steps](../13-status-and-next-steps.md).
