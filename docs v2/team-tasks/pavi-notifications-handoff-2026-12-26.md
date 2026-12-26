# Niviya: three local Notifications acceptance failures

Owner: @Niviya-SV (Notifications integration). Prepared for review by Pavi.

[Acceptance report](pavi-acceptance-2026-12-26.md) | [Sanitized structured evidence](evidence/2026-12-26-pavi/notifications-failures.json) | [Team tasks](README.md)

These are three failed scenarios with one confirmed local-launcher wiring limitation. No Notifications implementation is changed by this handoff. The seeded circle controls pass, so the results do not establish a general production Events or Notifications service defect.

## Candidate and safe reproduction environment

- Tested release: `310e856ca311c068ede854cd9c34e0fe782d48e4`, plus the local acceptance changes recorded in the linked report.
- Existing Compose project: `circleup-pavi-acceptance-20261226`; PostgreSQL/Valkey host ports `55434` / `56380`. Reuse the running instance; do not start, stop, restart or reset containers or volumes.
- Dashboard: http://localhost:25175 ; Member: http://localhost:25173 ; Admin: http://localhost:25174 .
- Installed Chrome 159.0.8154.108 through Playwright; separate contexts for `nandha.demo@example.test`, `pavi.demo@example.test` and `mohan.demo@example.test`. OTP values stay in memory and are not part of evidence.
- Original fresh-circle fixture: `44a30ac3-972c-4833-a4e6-4da136f3efb5`, named `Acceptance 1798270168845`, with three active synthetic members. A new synthetic circle with the same membership reproduces the missing recipient-session registration.
- Keep production Arrival Alerts delivery disabled. These are ordinary Events announcements/reminders, not Arrival Alerts. Do not implement Teacher Tracking, change Identity RPCs or compile Android for this reproduction.

## Common setup

1. Open the Member app in three independent browser contexts and sign in as the synthetic accounts above, retrieving OTP values only from the local dashboard.
2. As Nandha, create a fresh circle. Invite Pavi and Mohan by their reserved synthetic emails; accept in each recipient's own context. Verify three active members. Ensure this new group is not muted in the recipient's preferences.
3. Use browser UI/API response status capture to collect only method, path and HTTP status. Never record Authorization headers, cookies, access/refresh tokens, OTP values, MFA codes or private runtime configuration.

## NF-01: Nandha's event announcement in a fresh circle

1. As Nandha, create a future event through Events. The accepted run used title `acceptance-event-bbdbc7b1` and event ID `4bc74c1e-3d84-49ae-b7fa-5e7e69f4d419`; a new synthetic title is also suitable.
2. Open the event detail. Press **Notify everyone**, then **Send notification**.
3. Observe `POST /v1/groups/{freshGroupId}/events/{eventId}/announce` returning **202**.
4. In Pavi's context, open Notifications and load/refresh the inbox. Also inspect `GET /v1/notifications`, filtering items by the fresh group and kind `event.announce_requested`, for at least 20 seconds.

Expected: the eligible recipient gains one inbox item; the sender gains none. Notifications use the generic title **Group event announcement**, so do not search for the event title itself.

Actual: the UI announcement returned **202**, but the recipient gained **0** fresh-circle announcement items in 20 seconds. This scenario is **FAIL**. Sender exclusion cannot be fully accepted when no recipient delivery occurs.

Sanitized recorded request: `POST /v1/groups/44a30ac3-972c-4833-a4e6-4da136f3efb5/events/4bc74c1e-3d84-49ae-b7fa-5e7e69f4d419/announce -> 202`.

## NF-02: Pavi's event announcement in the same fresh circle

1. As Pavi, create another future event through Events. The accepted run used `acceptance-event-second-5d8da581`, event ID `1a76d554-addc-4796-b765-b30ba3107454`.
2. As Pavi, open its detail and press **Notify everyone**, then **Send notification**.
3. Observe the **202** announcement response. In Nandha's independent context, load/refresh Notifications and check the fresh group's `event.announce_requested` count for 20 seconds.

Expected: Nandha gains a recipient item, while Pavi is excluded as sender.

Actual: the second sender also received **202**, but the recipient gained **0** fresh-circle announcements in 20 seconds. This scenario is **FAIL**, reproducing the limitation from another account.

Sanitized recorded request: `POST /v1/groups/44a30ac3-972c-4833-a4e6-4da136f3efb5/events/1a76d554-addc-4796-b765-b30ba3107454/announce -> 202`.

## NF-03: a genuinely due reminder in a fresh circle

Arrange one synthetic event through the authenticated Events API, keeping its credential only in memory. Send `POST /v1/groups/{freshGroupId}/events` with this JavaScript-derived body:

```js
{
  title: 'acceptance-live-reminder-' + crypto.randomUUID(),
  place: 'Synthetic reminder check',
  startsAt: new Date(Date.now() + 65_000).toISOString(),
  timeZone: 'Asia/Kolkata',
  reminderMinutes: [1],
}
```

The create request must return **201**. A one-minute reminder offset for an event starting 65 seconds from now makes the reminder due in approximately five seconds. Do not alter clocks, database rows or scheduler state.

Expected: the existing scheduler/outbox/Notifications workers create an eligible recipient's `event.reminder_due` inbox item, visible with title **Group event reminder**.

Actual: the event was created with **201**, but no fresh-circle recipient reminder appeared within **30 seconds**. This scenario is **FAIL**. The fixture used the real wall clock; reminder metadata alone was not counted as delivery acceptance.

## Passing controls and root cause

The same running services delivered a seeded **CircleUp demo** UI announcement: the recipient inbox increased by one and the sender count stayed unchanged. A seeded-circle reminder, arranged with the same start-plus-65-seconds / one-minute-offset timing, also reached the inbox after roughly five seconds. See [announcement screenshot](evidence/2026-12-26-pavi/seeded-event-recipient-inbox.png), [reminder screenshot](evidence/2026-12-26-pavi/seeded-event-reminder-inbox.png) and the control rows in the structured evidence.

The launcher constructs its announcement consumer with this callback in [app.mts](../../scripts/local/app.mts):

```ts
const session = rosterSessions.get(groupId)?.();
if (!session) throw Error('No local roster session');
```

Only fixture seeding registers `rosterSessions.set(circle.id, () => owner)` for **CircleUp demo**. Circles created later in the browser have no entry. The callback fails before it can read their current roster. The [announcement consumer](../../services/notifications/src/announcements.ts) leaves failed stream items pending rather than acknowledging undelivered work. Its per-entry error handling allows another circle's valid work to continue, which matches the passing seeded controls.

Proposed owner action, not implemented here: resolve current eligible members through the established authorized Groups member-list interface for each group instead of relying on a demo-session map. Preserve membership authorization, sender exclusion, preference checks, deduplication and retry behavior. Do not substitute guessed fixture recipients or enable Arrival Alerts delivery to work around this issue.

## Retest checklist for Niviya

- Reproduce and resolve both fresh-circle sender cases above, checking recipient insertion and sender exclusion using inbox deltas.
- Verify fresh-circle due reminder delivery with the real five-second schedule.
- Keep the seeded controls passing and confirm retry/deduplication behavior for the already pending local envelopes without deleting stream data.
- Record the implementing commit and the new actual results. The current report remains **49 PASS / 3 FAIL / 2 BLOCKED / 1 NOT TESTED** until a real retest supersedes these three failures.
