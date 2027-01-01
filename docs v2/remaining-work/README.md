# Remaining work: finish by Thursday 31 December 2026, night

Friday 1 January 2027 is the deadline, so Thursday night is the real finish. Friday holds no planned work.

**Read this page, then only your own file:** [Nandha](nandha.md) · [Pavi](pavi.md) · [Mohan](mohan.md) · [Niviya](niviya.md)

New to the code? Read [the development guide](../11-development-guide.md) first. It shows how to run the app and add a feature, using chat as the example.

## Where we are

**Updated 30 December.** All 58 planned stories are built, and so is chat. All of Nandha's and Mohan's build tasks below are merged into `release`: N1 to N3, M2 to M4, F1 to F3, F8 to F13, and also F17 to F19. Pull requests are listed in their own files. For Pavi and Niviya, see their files.

What is missing is proof by hand:

- The final phone build with the real web address (M1). The version of 30 December was tried on Android phones.
- The hand tests without a tick in each personal list.
- `pnpm integration:verify` passed on `release` after #224. Look at it once more after the last merge.

Status reconciliation on **1 January 2027**: release
`8894536cca1e7fd305834f1adf586a68608e5d77` includes PR234 and PR235. See
[merged implementation status](#merged-implementation-status--1-january-2027)
below before treating an older gap or unchecked planning box as missing code.

## Who does what

Each task goes to the person who built that area before.

| Task | Owner | Built before | Can start | Reviewer |
| --- | --- | --- | --- | --- |
| N1 Share the newest work, fix the chat test | Nandha | Integration, releases | Now | Pavi |
| N2 Chat: typing and read marks | Nandha | Realtime (#17, #25) | After N1 | Mohan |
| N3 Swap one parent for another | Nandha | Parent links (#49, #87) | Now | Niviya |
| P1 Phone rings while closed or locked | Pavi | Android push (#146), ringing fix (#137) | Now | Nandha |
| P2 Chat: report a message, admin removes it | Pavi | Reported photos (#140) | Admin part now, screens after N1 | Nandha |
| P3 `https` invite links open the phone app | Pavi | Invitation links (#146) | Now | Mohan |
| P4 Invites by phone number | Pavi | Groups and invites (#10, #147) | **Already works**, only check it | Mohan |
| P5 Start a call from an event on the phone | Pavi | Event editing (#141) | After N1 | Niviya |
| M1 Phone builds and two-phone checks | Mohan | Android app (#7, #63, #126) | Now | Pavi |
| M2 Chat: photos | Mohan | Photos (#28 to #30) | After N1 | Nandha |
| M3 Finish the new design on the phone | Mohan | Phone app, icon (#106) | After N1 | Niviya |
| M4 iPhone: build it for the simulator | Mohan | Phone app | Now, but do it last | Nandha |
| V1 Chat: admin on/off switch | Niviya | Admin rules (#20, #21) | After N1 | Pavi |
| V2 Hide tabs of features that are off | Niviya | Web navigation (#18) | After N1 | Mohan |
| V3 Parent lock on a teen's notices | Niviya | Notification settings (#39) | Now | Nandha |
| V4 Finish the new design on web and admin, accessibility | Niviya | Web and admin screens | After N1 | Mohan |

"After N1" means after Nandha **pushes the branch**, not after it is merged. No other task waits for a teammate's task.

## If something blocks you

| Problem | Do this, do not wait |
| --- | --- |
| Nandha's branch is not pushed yet | Work on your "Now" tasks from `release` |
| The branch is pushed but not merged | Branch from it. Open your pull request to `release` after N1 merges |
| Another chat task is not merged | Build against the agreed chat format below |
| No Firebase project yet | Build and test with a fake sender. The real one is free and needs only a Google account |
| No public web address | Approve the link by hand on the test phone (P3) |
| No Apple account or Mac | Build for the iPhone simulator on GitHub's free Mac runner (M4) |
| Only one phone works | Use the phone with the Android emulator or the web app |
| No review after one hour | Any other teammate reviews |
| Staging is not ready | Demo from the local app |
| Stuck for 30 minutes | Post it in the group and take your next task |

## Agreed chat format

Everyone builds against this from the start. New fields are only added, so any merge order works.

```
GET /v1/groups/{groupId}/messages
{
  items: [{ id, senderId, body, createdAt, photoId? }],   photoId: Mohan (M2)
  nextCursor?,
  typing?: [userId],                                       Nandha (N2)
  readBy?: [{ userId, messageId }]                         Nandha (N2)
}
GET /v1/groups/{groupId}/messages/availability
{ enabled }                                                Niviya (V1)
```

`typing` and `readBy` come with the newest page only. An app must still work when an optional field is missing.

Hand tests are listed in each person's file. You test what **someone else** built, because the builder misses their own mistakes.

Hosting, S3 and monitoring stay with our DevOps teammate and are not listed here.

## Fixes from the code scan

Added 29 December. Details and files are in each personal list. **Must** items come before new features that are not yet started. F numbers are fixes; a task above keeps its own number.

| Owner | Must | If time |
| --- | --- | --- |
| Nandha | F1 chat scroll, F2 Home reload | F3 end-call confirm |
| Pavi | F4 school class owner, F5 confirm remove and leave, F6 bad phone token | F7 slow map |
| Mohan | F8 fake map on phone, F9 upload cancelled, F10 paste invite link | F11 number keyboard, F12 stuck photo, F13 form focus |
| Niviya | F14 old events and polls first, F15 empty inbox, F16 setup block | F17 to F19 admin and form messages |

## Timetable

| When | Nandha | Pavi | Mohan | Niviya |
| --- | --- | --- | --- | --- |
| **Tue 29, tonight** | **N1: push the branch**, F1 | Firebase project, start P1 with F6 | M1: set up the phones | Start V3 |
| **Wed 30, morning** | N1 merged, F2, N3 | Finish P1, F4 | M1: new build, F8 to F10 | V1, F14 |
| **Wed 30, afternoon** | Finish N3, start N2 | P2, F5 | M2 | V2, F15, F16 |
| **Wed 30, night** | N2 | Finish P2 | Finish M2, start M3 | Finish V3, start V4 |
| **Thu 31, until 12:00** | N2 merged | P5, P3 | M3 merged, M4 if time | V4 merged |
| **Thu 31, 12:00** | **No new features after this. Bug fixes only.** | | | |
| **Thu 31, 13:00 to 18:00** | Final full check, hand tests | Hand tests | New phone build, hand tests | Hand tests |
| **Thu 31, 18:00 to 21:00** | Fix, then rehearse together | Same | Same | Same |

If a task is not merged by Thursday 12:00, say so in the group chat right away. Do not merge half-finished work: the features that already work must keep working.

## Four rules that stop us blocking each other

**1. Use only your reserved migration number.** Numbers may merge in any order. Groups remembers migrations by number. If two files share a number, the second is **skipped without an error**.

| Service | File number | Owner |
| --- | --- | --- |
| Groups | `017` | Niviya, chat switch (V1) |
| Groups | `018` | Mohan, chat photos (M2) |
| Groups | `019` | Nandha, typing and read marks (N2) |
| Admin | `004` | Pavi, message reports (P2) |
| Identity | `011` | Nandha, parent swap (N3) |
| Notifications | `009` | Niviya, parent lock (V3) |
| Notifications | `010` | Pavi, ringing, only if needed (P1) |

**2. Chat tasks merge in any order.** Whoever is ready goes first, and the next person rebases. Four tasks change [messages.ts](../../services/groups/src/messages.ts) or [useChat.ts](../../packages/chat-ui/useChat.ts), so put new code in a new file and keep changes in those two small.

**3. Do not add a new live signal.** Older phone builds treat an unknown signal as an error. Use the existing `chat.changed` or `snapshot.changed`.

**4. Small pull requests to `release`.** One task each, several commits, with the [pull request format](../../.github/PR_GUIDE.md). Your reviewer answers within one hour; after that, any teammate may review.

## Decisions: already settled, nobody waits

These are working choices. Nandha can change one, but until then build this.

| Question | We do this |
| --- | --- |
| Firebase project | Pavi creates it tonight. Push messages cost nothing |
| Public web address | It is a setting. Test without it, fill it in when we have one |
| Invites by phone number | No SMS service. The owner sends the link from their own SMS or WhatsApp app, which already works |
| iPhone | A simulator build, no paid account |
| What a parent may lock | Email and push notices stay on. Muting a circle stays the teen's choice |
| Demo day | Always be ready to show what is merged. If the demo is Thursday, show Wednesday night's version |

**What stays impossible without money or outside help:**

- Installing the app on other people's iPhones needs a paid Apple account (US$99 a year).
- Links that open the app on every phone, without a manual step, need our real web address.
- The target of 5,000 people online needs staging.

**Our code repository is public.** Never commit the Firebase key files, `.env` files or real people's data. Send keys privately.

## Other checks on Thursday

These belong to no single story in the personal lists.

| Check | Owner |
| --- | --- |
| Unread count on the Notifications menu, web and phone | Niviya |
| Names of people who answered an event, web and phone. Passed in Chrome on 30 December | Mohan |
| Inbox notices for join requests, invitations, expenses and photos. Passed in Chrome on 30 December | Nandha |
| Names instead of IDs in the admin site. Evidence PR234 merged; three focused Chrome screen checks PASS on 31 December. [Screenshots and scope](../evidence/pavi/final-acceptance-handover-2026-12-30.md#admin-names-acceptance-evidence--31-december-2026). Formal acceptance by Nandha remains pending | Pavi |
| Event reminder in a **new** circle. It failed on 26 December. Passed in Chrome on 30 December | Mohan |
| Start a call from an event, web and phone | Niviya |
| A 10 MB photo is shared in under 5 s on 4G. Write down the real number | Mohan |
| [Load test](../../scripts/load/README.md) with up to 200 users on one computer. Done on 30 December: [results](../13-status-and-next-steps.md#checks) | Nandha |
| The ten checks in [Staging](../12-staging.md), after the DevOps teammate deploys. If that is late, do them on the local app | Everyone |

The target of 5,000 people online and 500 calls needs staging. Our local test does not prove it.

## Merged implementation status — 1 January 2027

[PR235](https://github.com/Nandha1306/CircleUp/pull/235) merged as
`598d4a0b331c1b4375b5957cac932cb9c322b528`, and
[PR234](https://github.com/Nandha1306/CircleUp/pull/234) as
`8894536cca1e7fd305834f1adf586a68608e5d77`. Both are reachable from the verified
release above; each final PR head passed all 17 hosted CI checks. No tests were
rerun for this documentation reconciliation. CI and merge do not establish
physical acceptance or a separate acceptance sign-off.

| Area | Implemented and existing evidence | Still unverified or incomplete |
| --- | --- | --- |
| Blocked-member location and pins | PR235 filters both directions outside school classes without stopping shares; existing school rules are preserved. Source: [Location routes](../../services/location/src/routes.ts), private [membership fields](../internal.proto); author-reported database coverage in [location-blocks](../../tests/location-blocks.test.ts) | This change has not been tried on a phone. Both people still appear in the member list; identity hiding is not implemented or newly assigned |
| Report target validation | PR235 adds `CheckReportTarget` for user/group/message targets. Admin refuses an unknown or unseen target when the dependency is configured and answers. [Report checks](../../services/admin/src/report-targets.ts), [database coverage](../../tests/admin-reports-db.test.ts) | Photo/call targets are not checked. Missing configuration or a Groups failure preserves acceptance of the report. DevOps must configure the mTLS settings in [Staging](../12-staging.md) |
| Chat notifications | PR235 adds `chat.message`, one unread notice per circle, sender/active-reader exclusion and an Open chat action on web/phone. [Consumer](../../services/notifications/src/activity.ts), [database coverage](../../tests/activity-notices-db.test.ts) | Directly reading chat without tapping the notice does not immediately mark that notice read. Physical/deployed provider delivery was not established by this change; deploy Realtime and Notifications before Groups |
| Sign-in code limit | PR235 implements 30 requests per address per 10 minutes at the gateway | DevOps must configure the real client address behind a load balancer; multiple gateway counters are separate |
| Retention rules | PR235 adds [written retention rules](../14-data-retention.md) | This does not add automatic deletion deadlines for all data or establish backup/provider-copy retention |
| Admin names | PR234 merges Pavi's three local Chrome screen checks and sanitized screenshots | Evidence complete; explicit acceptance by Nandha is not recorded in the reviewed PR reviews/comments and remains pending |

## Known gaps with no owner yet

Nobody is assigned to these. Nandha decides whether any must be done this week. Details: [Threats](../10-threats.md).

- A blocked person still sees your identity in the member list of a shared circle. Location/pin filtering is implemented as scoped above; do not equate this with identity hiding.
- A removed member leaves a running call after a short delay, not at once.
- Photo/call report targets remain unchecked. User/group/message checking still accepts the report if unconfigured or Groups does not answer; broader validation or a different failure policy needs Nandha's decision and owner assignment.
- Uploaded photos have no virus scan or automatic moderation.
- Written retention rules now exist, but most data still has no automatic expiry; backup/provider copies need a separate retention decision.
- Opening chat directly does not immediately mark its inbox notice read. The earlier gap claiming chat has no notice is superseded by PR235; Nandha/Notifications ownership and approval are needed for any further change.

## A task is finished when

- [ ] It works on web **and** phone, with loading, empty, error and "no longer a member" states.
- [ ] Tests cover success, refusal and a repeated request.
- [ ] `pnpm check` passes. Run the database tests of your area too: they are skipped unless their address is set ([ci.yml](../../.github/workflows/ci.yml) shows it).
- [ ] New routes are in [openapi.json](../openapi.json), new limits in [Rules](../08-rules.md), new workers and settings in [Staging](../12-staging.md).
- [ ] The pull request is merged and you ticked the task in your own file.

Someone else then tries it by hand. Record that in [Story evidence](../07-story-evidence.md).

## Every evening at 21:00, each person posts

1. What merged today, with the pull request number.
2. What I finish next, and when.
3. What slows me down, and which task I do meanwhile.
