# Backend plan for Tuesday 29 December

Scope: the backend part of today's row in the [timetable](README.md#timetable). Nothing here is built yet.

| Order | Task | Branch | Listed owner |
| --- | --- | --- | --- |
| 1 | F6: one bad phone token stops everyone's notices | `feat/call-push` | Pavi |
| 2 | P1: phone rings while closed or locked (server part) | `feat/call-push` | Pavi |
| 3 | V3: parent lock on a teen's notices (server part) | `feat/parent-notice-lock` | Niviya |

**Not here:** N1 (commit, push, chat test) and F1 stay in the redesign worktree, because their files are changed there. N3, F4 and V1 are Wednesday's.

## Two worktrees

| Folder | Branch | May change |
| --- | --- | --- |
| `D:\fullstack-project` | `feat/design-screens` | `apps/`, `packages/*-ui`, `packages/browser`, `packages/notifications`, UI tests |
| `D:\fullstack-project\.tmp\backend-today` | `feat/call-push`, later `feat/parent-notice-lock` | `services/`, `scripts/local/`, event schema, `openapi.json`, `12-staging.md`, new backend tests |

- Both start from commit `fac3028`. The redesign tree has no uncommitted change under `services/`.
- Create the second branch from `feat/design-screens`, not from `feat/call-push`, so each pull request stays separate.
- Pull requests to `release` open after N1 is merged. Both branches contain N1's commits until then.
- Only one worktree can run `pnpm local:up` at a time: both use the same containers and ports.

---

## Task 1. F6: one bad token must not stop the batch

**Cause.** [phone-push.ts](../../services/notifications/src/phone-push.ts): `notify` answers `retry` for every error except `UNREGISTERED`. `sendPhonePushes` then throws and rolls back all 20 notices. The oldest are picked first, so the same bad token blocks the queue on every round.

**Change.** `notify` gets a fourth answer, `rejected`:

| Firebase answer | Result | Action |
| --- | --- | --- |
| 2xx | `sent` | Count it |
| `UNREGISTERED` | `gone` | Delete the device, as today |
| `INVALID_ARGUMENT`, `SENDER_ID_MISMATCH` | `rejected` | Skip this device, keep its row |
| 401, 429, 5xx, a 403 without `SENDER_ID_MISMATCH`, anything unknown | `retry` | Roll back and retry, as today |

Keep a rejected device: `INVALID_ARGUMENT` can also mean that **our** message is wrong. Log only the number of rejected devices, never a token, so that mistake is visible.

**Tests**
- `tests/phone-push.test.ts`: one case per row of the table.
- New `tests/phone-push-db.test.ts` (needs `CU059_TEST_URL`): a rejected device beside a good one: the good one is sent and `phone_push_due` is cleared. A 503 leaves `phone_push_due` set.

---

## Task 2. P1: ring a closed or locked phone

```
Calls: startCall -> call.ringing (+ callerId, calleeId) -> calls.events
  -> call-push-worker (new) -> Groups: current members, minus those who blocked the caller
  -> keep Android devices with push on and the circle not muted -> Firebase, high priority
```

### 2.1 Event contract

1. [valkey-events.schema.json](../valkey-events.schema.json), `call.ringing` only: add `callerId` and `calleeId` as **optional** UUIDs in `data`. Add `callerId` to the example.
2. [calls.ts](../../services/calls/src/calls.ts), `queueEvent`: add both fields for `call.ringing` only.

   ```ts
   data: {
     groupId: call.group_id,
     callId: call.id,
     ...(type === 'call.ringing' && {
       callerId: call.started_by,
       ...(call.callee_id && { calleeId: call.callee_id }),
     }),
   },
   ```

**Deploy risk.** The schema forbids unknown fields, and each image holds its own copy. An old Realtime would reject the new event, and the in-app ringing would stop. **Deploy Realtime before Calls.** Add this to [Staging](../12-staging.md).

### 2.2 Migration `010_call_ring_receipts.sql`

```sql
-- One row per call and phone, so a repeated event never rings the same phone twice.
CREATE TABLE call_ring_receipts (
  call_id uuid NOT NULL,
  device_id uuid NOT NULL REFERENCES notification_devices(device_id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, device_id)
);
```

The plan says `010` "only if needed". It is needed: a call must not create an inbox row, so there is nowhere else to remember that a phone already rang. The cascade also covers account deletion.

### 2.3 Sender

In `PhonePush`, move the shared request into one private method and add `ring(token, secondsLeft)`:

- `android.priority: 'high'`, `ttl: '<secondsLeft>s'`, channel `circleup-calls`, tag `circleup-call`.
- Title "CircleUp", body "Incoming call. Open CircleUp to answer.", data `{ kind: 'call' }`.
- No name, circle ID or call ID.

### 2.4 New `services/notifications/src/call-push.ts`

`receiveCallRinging(value, currentMembers, sender, now)`:

1. Check the event with `validate`. Ignore other types from Calls.
2. Stop if `callerId` is missing. Never ring without knowing the caller.
3. `secondsLeft = 60 - age`, using `occurredAt`. Stop below 5 seconds. This also skips old events when the worker starts for the first time.
4. `currentMembers(groupId, callerId)`: Groups already removes people who blocked the caller.
5. Remove the caller. For a one-to-one call keep only `calleeId`, and only if still a member.
6. Claim the phones in one statement: insert receipts for Android devices whose owner has push on and has not muted the circle, `ON CONFLICT DO NOTHING`, and return only the new ones.
7. Send to all claimed phones at the same time. Delete `gone` devices. Skip `rejected`.
8. For `retry` or a network error, delete **only those** receipts, then throw. The next try rings only the phones that were missed.
9. Delete receipts older than one day.

**Choice:** claim before sending. If the worker crashes in between, a phone misses one ring. The other order could ring twice.

`CallPushConsumer` copies `PollInboxConsumer`, with three differences:

- stream `calls.events`, group `notifications-call-push-v1`;
- retry after **5 seconds**, not 60: after 60 seconds the call is over;
- an invalid event goes to the existing `deadLetter`, then is acknowledged.

### 2.5 Worker and wiring

- [ ] `call-push-worker.ts`: copy `poll-inbox-worker.ts`. Refuse to start without `phonePush()`, as `phone-push-worker.ts` does.
- [ ] [Dockerfile](../../services/notifications/Dockerfile): build line, `node --check`, and the `COPY` list.
- [ ] `package.json`: script `notifications:calls`.
- [ ] [app.mts](../../scripts/local/app.mts): its own loop when `phoneSender` exists, so slow Firebase calls do not delay other workers. Close it on shutdown.
- [ ] [Staging](../12-staging.md): the worker table, "All nine" becomes ten, the deploy order, and the Firebase row.
- [ ] [ci.yml](../../.github/workflows/ci.yml): run the two new database tests.

### 2.6 Tests: new `tests/call-push-db.test.ts`, with a fake sender

| Case | Expected |
| --- | --- |
| Group call | Everyone except the caller |
| One-to-one call | Only the called person |
| Called person has left the circle | Nobody |
| Member blocked the caller, muted the circle, or turned push off | No ring |
| No `callerId`, or an event older than the ringing time | Nobody |
| Same event twice, and eight at once | One ring per phone |
| Firebase fails for one phone, then works | Only that phone is tried again |
| Message content | No IDs or names; lifetime is 60 seconds or less |

Also extend `tests/calls-db.test.ts` (fields for group and one-to-one calls) and `tests/calls.test.ts` (Realtime accepts the event with and without the new fields).

### 2.7 Handed to the frontend worktree

[PhoneNotifications.tsx](../../apps/mobile/features/notifications/PhoneNotifications.tsx): create channel `circleup-calls` (highest importance, sound) **when the app opens**, not only on "Turn on". Phones registered earlier would otherwise not have the channel. Do it together with F16, which changes the same file.

**P1 is finished only when a locked phone rings.** That needs this change, Firebase keys and a new phone build. Until then say: "server part done, tested with a fake sender".

**Known limit:** the notice stays on the phone after the caller hangs up.

---

## Task 3. V3: parent lock on a teen's notices

**Rule:** a parent locks email and push **on**. Muting stays the teen's choice.

### 3.1 Migration `009_notification_locks.sql`

```sql
-- A lock counts only while Identity still confirms the parent link.
CREATE TABLE notification_locks (
  child_id uuid NOT NULL,
  guardian_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (child_id, guardian_id)
);
CREATE INDEX notification_locks_guardian ON notification_locks(guardian_id);
```

One row per parent: a teen may have two parents, and one leaving must not end the other's lock.

### 3.2 Identity check

Add `isGuardian(guardianId, childId)` to [identity-activity-grpc.ts](../../services/notifications/src/identity-activity-grpc.ts), calling `CheckGuardian`. It already means "approved link **and** child under 18". Notifications' certificate is already allowed to ask, so Identity does not change.

The API process needs this client too, not only the workers. Create it from `MEMBER_IDENTITY_TARGET` and `IDENTITY_NOTIFICATION_TLS_DIR`. Set the second one in the local app. If it is not configured, the lock routes answer 503 and everything else still works.

### 3.3 Routes (new file `services/notifications/src/locks.ts`)

| Route | Who | Answer |
| --- | --- | --- |
| `GET /v1/notifications/children/{childId}/lock` | Parent | `{ "locked": true }` for this parent's own lock |
| `PUT /v1/notifications/children/{childId}/lock` with `{ "locked": true }` | Parent | The same shape |

Both check `isGuardian` first: 403 if not the parent, 503 if Identity does not answer, 400 for a wrong ID or body.

Locking does two things in one transaction: saves the lock, and sets the teen's email and push to **on** while keeping muted circles. The sending code then needs no change. Unlocking deletes only this parent's row and leaves the settings as they are.

### 3.4 The teen's settings

`PUT /preferences`:

1. Email and push both on: save as today, with no call to Identity.
2. Otherwise read the teen's locks and ask Identity about each.
3. Delete each lock that Identity says has ended.
4. If one still counts: **403**, code `LOCKED_BY_PARENT`, "Your parent keeps email and push notices on."
5. If Identity does not answer: 503. Do not save "off".

Take the same `pg_advisory_xact_lock` for the teen when locking and when saving. Do the Identity calls **before** the transaction, then check inside it that no lock was added meanwhile. Otherwise a lock and a save at the same moment could store "off" under a lock.

`GET /preferences` and the `PUT` answer gain `lockedByParent: boolean`. Existing apps ignore extra fields here (`checkPreferences` copies three fields only). The request body stays at exactly three fields. If Identity is down during a read, show the saved lock.

### 3.5 Everything else it touches

- [ ] `erasure.ts`: delete locks where the member is the child **or** the parent.
- [ ] `export.ts`: list the member's locks with their role and date, without the other person's ID.
- [ ] `db.ts`: `checkDatabaseReady` also reads `notification_locks`.
- [ ] [openapi.json](../openapi.json): two new operations. `Prefs` forbids extra fields and is shared with the request, so add a separate response schema. Update the export schema.
- [ ] [Rules](../08-rules.md): the lock rule. [Staging](../12-staging.md): the API needs `IDENTITY_NOTIFICATION_TLS_DIR`.

### 3.6 Tests: new `tests/notification-locks-db.test.ts`

| Case | Expected |
| --- | --- |
| Parent locks a teen who had both off | Both on, muted circles unchanged |
| Stranger, or the teen, uses the lock route | 403, nothing saved |
| Locked teen turns email or push off | 403 `LOCKED_BY_PARENT`, settings unchanged |
| Locked teen mutes a circle | Saved |
| Link ended, or teen turned 18 | "Off" is saved and the old lock is deleted |
| Two parents, one unlocks | Still locked |
| Identity down while saving "off" | 503, not saved |
| Lock and "off" sent together, many times | Never ends locked with "off" |
| Lock twice, unlock twice | Same answer, no error |
| Delete account, download data | Locks removed; locks listed |

### 3.7 Handed to the frontend worktree

The parent's switch in `Family.tsx`, and "Locked by your parent" in the web and phone settings. `Family.tsx` already has uncommitted redesign changes, so do not edit it here.

---

## Checks and commits

| Commit | Content |
| --- | --- |
| 1 | `fix(notifications): skip a rejected phone token` |
| 2 | `feat(calls): name the caller in ringing events` |
| 3 | `feat(notifications): ring closed phones for a call` |
| 4 | `chore(platform): wire the call worker` with the documents |
| 5 | Second branch: `feat(notifications): let a parent keep notices on`, then its documents |

While working, run only the tests of the task. Before each pull request, run once: `pnpm check`, the database tests above, `pnpm integration:verify`, and a build of the Notifications image.

Database tests are **skipped, not failed**, without `CU059_TEST_URL` and `CALLS_TEST_URL`. Read the summary and confirm they ran. Never point them at real data.

Update the matching lesson under `learning/` for both tasks. Lessons are kept out of Git.

## Stop line for tonight

1. Task 1 is small and fixes a real fault: finish it first.
2. Then Task 2 up to 2.6.
3. Start Task 3 only when Task 2 passes. The timetable asks only for a **start** on P1 and V3 tonight.
