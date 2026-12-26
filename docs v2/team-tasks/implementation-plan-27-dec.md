# Implementation draft: tasks for 27 December 2026

**Status on 27 December:** tasks 1, 2, 3, 5 and 6 are merged (#129, #130, #131, #134, #133).
Task 4 is built in #132, with green checks, but **not merged**. Hand tests are not run. The code
below was the draft; the merged code is the truth where they differ. All open work is in
[pending-tasks.md](pending-tasks.md).

| # | Task | Branch | Size | Merge before |
|---|---|---|---|---|
| 1 | Phone vibration fix, PR #129 | Mohan's branch | Small | **Merged** |
| 2 | Call limits page | `feat/call-limits-page` | Small | 6 pm |
| 3 | Report and remove a photo | `feat/photo-reports` | Medium | **2 pm**, before the phone build |
| 4 | Inbox notices | `feat/activity-notices` | Medium | 6 pm |
| 5 | Demo handbook and script | `docs/demo-script` | Small | 6 pm |
| 6 | Missing documents | `docs/project-records` | Medium | 6 pm |

**Suggested order:** 3, 2, 4, 5, 6. Task 3 comes first because the phone build waits for it.

**Rules for every task**

1. Start a new branch from the latest `release`.
2. Run `pnpm check`, plus the database tests of the services that changed.
3. Update the learning guide in the same pull request.
4. Merge only when all checks are green.
5. A task that misses its time waits until after the demo.

## Task 2: call limits page

**Problem:** the server can limit calls, but an admin has no page to change the limits.

**Step 1.** In [Editor.tsx](../../apps/admin/features/policies/Editor.tsx), allow the new domain:

```ts
type Domain = 'identity' | 'groups' | 'media' | 'location' | 'expenses' | 'events' | 'calls';
```

**Step 2.** In the same file, show history only where the server has it:

```tsx
{view && ['identity', 'groups', 'media', 'location'].includes(domain) && <section>
```

**Step 3.** In [src.tsx](../../apps/admin/src.tsx), add the page after Events:

```tsx
Calls: <Editor key="calls" domain="calls" />,
```

No server change is needed. The address `/v1/admin/policies/calls` exists, and the local admin
already has the `calls` permission. The form draws its fields from the server's answer:

| Field | Meaning | Allowed |
|---|---|---|
| `enabled` | Calls on or off | Yes or no |
| `callMaxParticipants` | People in one call | 1 to 100 |
| `callMaxSeconds` | Longest call | 1 to 86400 seconds |

**Step 4. Test**

- Add `calls` to the list in `tests/browser-policy-conditional.test.ts`.
- By hand: set the limit to 2, and a third person cannot join. Turn calls off, and a new call is refused.

**Step 5. Guide:** `learning/services/calls/06-policy-events-wiring.md`.

## Task 3: report and remove a photo

**Problem:** the server accepts photo reports, but no screen sends one. An admin cannot remove
a photo.

**Flow:** the member reports a photo → the admin sees the report → the admin removes the photo →
it disappears for everyone → the admin closes the report with a reason.

### 3a. Member side

**Step 1.** In [media-client](../../packages/media-client/index.ts), add `report` to the shared
client. Web and phone both use it:

```ts
/** Report a photo to the admins. The key makes a repeated request safe. */
async report(photoId: string, reason: string, key: string, signal?: AbortSignal) {
  validKey(key);
  const text = reason.trim();
  if (!uuid.test(photoId) || !text || text.length > 1000) throw error(400);

  try {
    await call('/reports', 'POST', { targetType: 'photo', targetId: photoId, reason: text }, key, signal);
  } catch (e) {
    const status = e instanceof MediaClientError ? e.status : 0;
    if (status === 409)
      throw new MediaClientError(409, 'ALREADY_REPORTED', 'You already reported this photo.');
    if (status === 429)
      throw new MediaClientError(429, 'TOO_MANY_REPORTS', 'You sent many reports today. Try again tomorrow.');
    throw e;
  }
},
```

**Step 2.** Add a small shared hook, `packages/media-client/useReport.ts`. It keeps:

- which photo is being reported, the reason, a busy flag and a message
- one key, which stays the same while the text is unchanged. Pressing Send twice then saves one report
- `open(photoId)`, `close()` and `send()`

**Step 3.** Use the hook in [Album.tsx](../../apps/web/features/Album.tsx) and
[AlbumScreen.tsx](../../apps/mobile/features/photos/AlbumScreen.tsx). Add "Report photo" next to
"Delete photo", then a reason box with Send and Cancel. Show it only for photos that are ready.
Close it when the circle changes or the app is hidden, like the delete question.

### 3b. Server side

**Step 4.** In [deletions.ts](../../services/media/src/deletions.ts), find the photo's circle and
reuse the existing delete:

```ts
/** Remove a reported photo for an admin. The route checks the permission first. */
async removeByAdmin(admin: string, photo: string, key: string, requestId: string) {
  const { rows } = await this.pool.query(
    'SELECT group_id FROM media.photo_reservations WHERE id=$1',
    [photo],
  );

  if (!rows[0]) throw new MediaError(404, 'PHOTO_NOT_FOUND', 'Photo is unavailable');

  // An admin may remove any photo, exactly as the circle owner can.
  await this.delete(admin, rows[0].group_id, photo, key, 'owner', requestId);
}
```

The existing code already frees the storage once, clears the folder cover, hides the photo and
sends `photo.deleted`. No database change is needed.

**Step 5.** In [routes.ts](../../services/media/src/routes.ts), add
`POST /v1/admin/photos/:photoId/remove`:

1. Refuse if the caller has no **global `reports`** permission (403).
2. Check that the photo ID is valid and that there is no body or query (400).
3. Check the retry key (400).
4. Call `removeByAdmin`, then answer 204.

The permission check goes in [member-access.ts](../../services/media/src/member-access.ts) as
`authorizeReports`, next to `authorizeAdmin`. It uses
`requirePolicyAdmin(request, 'reports', { type: 'global' })`. If the check is missing from a
setup, the route must refuse the request.

**Step 6.** Describe the address in [openapi.json](../openapi.json) with port 8106 and
`adminBearer` security. The gateway makes its routes from this file.

### 3c. Admin side

**Step 7.** In [Reports.tsx](../../apps/admin/features/reports/Reports.tsx), show **Remove photo**
on open photo reports, with a confirmation:

```ts
await api(`/admin/photos/${report.target.targetId}/remove`, 'POST', undefined, key);
```

Then show: "Photo removed. Now resolve the report."

### 3d. Tests

| Case | Expected |
|---|---|
| Admin with the permission removes a photo | 204, and the photo is gone |
| Normal member calls the admin address | Refused |
| Admin without the permission | 403 |
| Same request twice | 204 both times. Storage is freed once |
| Unknown photo | 404 |
| Wrong ID or no retry key | 400 |
| Member sends the same report again after a failure | One report |

Files: `tests/media-delete.test.ts`, `tests/media-delete-db.test.ts`, `tests/media-client.test.ts`.

**Guides:** `learning/media/04-photo-deletion.md` and `learning/services/admin/01-reports.md`.

**Limit:** the admin reads the report text but does not see the photo. Showing private photos
to admins needs its own decision.

## Task 4: inbox notices

**Problem:** Expenses and Media already publish these events, but nobody gets a message.

| Event | Who gets it | Text |
|---|---|---|
| `expense.created` | Circle members, except the person who added it | New expense in your circle |
| `settlement.confirmed` | The person who paid | Your payment was confirmed |
| `photo.ready` | Circle members, except the uploader | New photos in your circle |

**Step 1.** In the [event contract](../valkey-events.schema.json), add **optional** fields. Being
optional, they keep the events that are already waiting valid.

```json
"actorId": { "type": "string", "format": "uuid" }
```

`settlement.confirmed` also gets `payerId`, with the same type.

**Step 2.** Fill the fields where the events are made:

| File | New data |
|---|---|
| [repository.ts](../../services/expenses/src/repository.ts) | `{ groupId, expenseId: id, actorId }` |
| [settlements.ts](../../services/expenses/src/settlements.ts) | `{ groupId, settlementId, actorId, payerId: row.from_user_id }` |
| [image-worker.ts](../../services/media/src/image-worker.ts) | `{ groupId, photoId, actorId: row.uploader_id }`, only for `photo.ready` |

**Step 3.** Add `services/notifications/src/activity.ts`. It follows
[poll-inbox.ts](../../services/notifications/src/poll-inbox.ts):

1. Check the event against the contract, and check that it came from the right service.
2. Ignore other event types, and old events without `actorId`.
3. Ask Groups for the current members with `currentMembers(groupId, actorId)`. Groups leaves out
   anyone who blocked the actor.
4. For a payment, keep only the payer. For the others, leave out the actor.
5. Save the notices with one database command:

```sql
INSERT INTO notifications(event_id,user_id,kind,title,group_id)
SELECT $1,a.user_id,$2,$3,$4 FROM unnest($5::uuid[]) AS a(user_id)
WHERE NOT EXISTS (
    SELECT 1 FROM notification_preferences p
    WHERE p.user_id=a.user_id AND $4=ANY(p.muted_group_ids))
  AND NOT ($2='photo.ready' AND EXISTS (
    SELECT 1 FROM notifications n
    WHERE n.user_id=a.user_id AND n.group_id=$4 AND n.kind=$2 AND NOT n.is_read))
ON CONFLICT (event_id,user_id) WHERE event_id IS NOT NULL DO NOTHING
```

6. Tell the queue that the event is finished. If something failed, it is tried again later.

**Why no new table:** the inbox already allows only one notice for each event and person.

**Why the photo rule:** a member with an unread photo notice for that circle gets no second one.
Twenty uploads then make one notice.

**Step 4.** Run two consumers, one for `expenses.events` and one for `media.events`. Both use
their own queue group, `notifications-activity-v1`, so other readers are not affected.

- **Local app:** start and close them in [app.mts](../../scripts/local/app.mts), next to `pollInbox`.
- **Deployment:** add `activity-worker.ts`, modelled on `poll-inbox-worker.ts`, the
  `notifications:activity` command in `package.json`, and its build line in the notifications
  `Dockerfile`.

**Step 5. Tests**

| Case | Expected |
|---|---|
| Expense added | Others get one notice. The person who added it gets none |
| Same event twice | One notice |
| Member blocked the actor, or muted the circle | No notice |
| Member already left the circle | No notice |
| Payment confirmed | Only the payer gets a notice |
| Three photos | One unread notice |
| Old event without `actorId` | No notice, and it is not tried again |
| Groups is not available | Tried again later. Nothing is lost |

- New file: `tests/activity-notices-db.test.ts`.
- Update the exact event data expected in `expense-events`, `expenses-db` and
  `expense-settlements-db` tests.

**Privacy:** a notice has no amount, name or photo.

**Guide:** new page `learning/notifications/10-activity-notices.md`.

**Deployment order:** update the contract file in every service before the new event fields are
sent. An older service would refuse the unknown field.

## Task 5: demo handbook and script

**Step 1.** Correct the [handbook](../../learning/demo/README.md):

| Old text | New text |
|---|---|
| The demo does not send real emails | It can send real sign-in emails when a Brevo key is set |
| Events has no admin screen | Event settings are in the admin site |
| Nothing turns expense and photo events into messages | Correct this only if task 4 is merged |

**Step 2.** Add `learning/demo/10-demo-script.md`. Each step has: presenter, what to click, what the
audience sees, and what to do if it fails.

1. Sign in on web and on a phone.
2. Create a circle and invite someone.
3. Share live location, then stop.
4. Add a photo.
5. Add an expense and settle it.
6. Vote in a poll and make an event from the winner.
7. Call the group from the event.
8. In the admin site, set the call limit to 2 and show that a third person is refused.
9. Teacher, parent and student, if part 1 of the pending list passed.

Presenter names are suggestions until the team agrees.

## Task 6: missing documents

| New file in `docs v2` | Content | Where the facts come from |
|---|---|---|
| `07-story-evidence.md` | 58 stories: code, automated test, hand test | Full plan, code and `tests/` |
| `08-rules.md` | Each rule, its default and the service that checks it | Database migrations and policy code |
| `09-decisions.md` | Each main choice, the reason and the cost | Current architecture and code |
| `10-threats.md` | What could go wrong, how we stop it, what is still open | Code and security tests |

Hand tests stay "not run" until somebody runs them. Link all four files from `docs v2/README.md`.

## If something goes wrong

| Problem | What we do |
|---|---|
| A merged task breaks the demo path | Revert its pull request. Each task has its own |
| Task 4 is reverted | Keep the optional fields in the contract, so events already sent stay valid |
| The phone build fails | Show the demo in browsers |
