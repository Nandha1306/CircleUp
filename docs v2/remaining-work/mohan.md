# Mohan: phone builds, chat photos, phone design

Read [the shared plan](README.md) first. Your past work here: Photos, Expenses, Polls, the Android app and its icon.

## M1. Phone builds and two-phone checks

**Tonight, without Nandha's branch:**

- [ ] Install the current `release` app on two real phones, using the [mobile guide](../../apps/mobile/README.md). This finds computer and cable problems early.
- [ ] Only one phone works? Use it with the Android emulator or the web app.
- [ ] Add Pavi's `google-services.json` to your build when it is ready. The app also builds without it.

**Wednesday, from Nandha's pushed branch:**

- [ ] Build again. The older app does not know the chat signal.
- [ ] On both phones, check: chat, a call, live location, an arrival alert.
- [ ] Report each problem to the owner of that feature the same day.

**Thursday 13:00, after the last merge:**

- [ ] Make the final build and install it on every demo phone.

## M2. Chat: photos (Wednesday)

Start from Nandha's pushed branch. Use the [agreed chat format](README.md#agreed-chat-format) and merge whenever you are ready.

**Today:** chat is text only.

**Goal:** a member picks a photo in the chat, and it appears as a message.

**Simplest way:** use the album you already built. The chat uploads the photo to the circle's album, then sends a message that holds the photo's ID. The photo is therefore also visible in the album: say this on the screen.

1. Migration `018` in Groups: add an optional `photo_id` to `group_messages`, and allow an empty text **only** when there is a photo.
2. In [messages.ts](../../services/groups/src/messages.ts), accept `photoId` when sending, and return it. The repeated-request check must compare the photo as well as the text.
3. In [useChat.ts](../../packages/chat-ui/useChat.ts), wait until the photo is ready, then send. If the upload fails, keep the draft.
4. Show it on [web](../../apps/web/features/GroupChat.tsx) and [phone](../../apps/mobile/features/GroupChat.tsx) with the existing [media client](../../packages/media-client/index.ts).
5. Media checks membership each time a photo is opened, so a wrong ID shows nothing private. Show "Photo not available" for a missing or deleted photo.
6. Update [openapi.json](../openapi.json) and the data download in [export.ts](../../services/groups/src/export.ts).

**Test:** text only still works, photo only, both, a non-member, the same request twice, and a deleted photo. Extend [group-chat-db.test.ts](../../tests/group-chat-db.test.ts).

## M3. Finish the new design on the phone (Wednesday to Thursday 12:00)

The phone's circle page already has the new tabs: [PhoneCircleLayout.tsx](../../apps/mobile/features/shell/PhoneCircleLayout.tsx). Reuse [phoneUi.tsx](../../apps/mobile/features/shell/phoneUi.tsx) and do not invent new styles.

**You do not need the design file.** The finished circle page and the colours in `phoneUi.tsx` are the model.

These screens were not changed by the redesign, or still use old colours. Found by comparing files, not by looking at the app, so some may already look right:

- [ ] Inbox: [MobileInbox.tsx](../../apps/mobile/features/auth/MobileInbox.tsx)
- [ ] Notification settings: [MobilePreferences.tsx](../../apps/mobile/features/auth/MobilePreferences.tsx) and [PhoneNotifications.tsx](../../apps/mobile/features/notifications/PhoneNotifications.tsx)
- [ ] Open an invite link: [InvitationLink.tsx](../../apps/mobile/features/links/InvitationLink.tsx)
- [ ] Parent links: [MemberParentLinks.tsx](../../apps/mobile/features/shell/MemberParentLinks.tsx)
- [ ] Download my data and delete my account: [ExportMyData.tsx](../../apps/mobile/features/shell/ExportMyData.tsx), [DeleteMyAccount.tsx](../../apps/mobile/features/shell/DeleteMyAccount.tsx)
- [ ] Expenses: [GroupExpenses.tsx](../../apps/mobile/features/shell/GroupExpenses.tsx)
- [ ] First loading screens: [App.tsx](../../apps/mobile/App.tsx), [RealtimeMemberApp.tsx](../../apps/mobile/RealtimeMemberApp.tsx)

Check each one with large text and on a small phone. Change only the look, not how it works.

## Fixes found in the code scan (29 December)

Found by reading the code; nobody has reproduced them in the running app. Do **Must** items first.

- [ ] **F8. Must. The phone Map tab shows a fake park,** and its demo buttons save fake positions to the real circle. Hide the park and demo buttons; keep the list with "Open in Maps": [ConnectedGroups.tsx](../../apps/mobile/features/shell/ConnectedGroups.tsx), [Location.tsx](../../packages/location-ui/Location.tsx). A real map on the phone is a bigger job.
- [ ] **F9. Must. Leaving the Photos tab cancels the upload.** Keep the album mounted after the first visit, as the map is: [PhoneCircleLayout.tsx](../../apps/mobile/features/shell/PhoneCircleLayout.tsx).
- [ ] **F10. Must. There is nowhere to paste an invite link** until you tap "New group": [PhoneCircleLayout.tsx](../../apps/mobile/features/shell/PhoneCircleLayout.tsx).
- [ ] **F11. If time. Money fields open the letter keyboard.** Add a number option to `Field`: [MemberControls.tsx](../../apps/mobile/MemberControls.tsx).
- [ ] **F12. If time. A photo can stay "processing" for ever** and still use storage space. After the last retry, mark it failed and free the space: [image-consumer.ts](../../services/media/src/image-consumer.ts).
- [ ] **F13. If time. Photo and folder forms open far from the button** (web). Move the cursor to the form: [Album.tsx](../../apps/web/features/Album.tsx).

**Finished when:** each fix has a test or a written hand check.

## M4. iPhone: build it for the simulator (last, only if time)

No Apple account and no Mac needed. Do it after M2, M3 and your **Must** fixes.

1. On your own computer, in `apps/mobile`, run `npx expo export --platform ios`. This finds missing iPhone code early.
2. Add an iPhone app name (`ios.bundleIdentifier`) to [app.json](../../apps/mobile/app.json).
3. Add a GitHub workflow on a `macos-latest` runner that prepares the iPhone project and builds it for the simulator, unsigned. [These runners are free for public repositories](https://docs.github.com/en/billing/reference/actions-runner-pricing), and ours is public.
4. Let the workflow start on a push to your own branch. A manual start button works only after the file is on `main`.

**Finished when:** the simulator build passes. Say "builds for iPhone, not tested on one". Installing it on other people's iPhones needs a paid Apple account.

## Hand tests (Thursday afternoon)

You test Groups, Location and chat, mostly on the two phones.

- [ ] US-013 Create a circle
- [ ] US-014 Invite by email, by link, and by phone number through SMS or WhatsApp
- [ ] US-015 Accept and decline
- [ ] US-016 Remove a member. They must lose access at once
- [ ] US-017 Transfer ownership
- [ ] US-018 Leave a circle
- [ ] US-020 Share live location with real GPS
- [ ] US-021 Share a pin
- [ ] US-022 See members on the map
- [ ] US-023 Teacher sees students, only with consent
- [ ] US-024 Arrival notice
- [ ] Chat: send, delete, older messages, a blocked person, no internet, photo, typing, seen
- [ ] Speed: join under 2 s, location under 3 s, call under 5 s. Write down the numbers, including the bad ones
