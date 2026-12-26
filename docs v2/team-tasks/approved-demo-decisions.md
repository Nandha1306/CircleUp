# Approved delivery decisions for 25–28 December 2026

Source: Nandha's decisions supplied by Mohan in the project conversation.
These decisions supersede conflicting earlier task notes and unapproved
implementation proposals. They approve scope and behavior, not completion.
Use the original Tracker for status and attach actual PR/test evidence.

## Delivery order

| When | Mohan's work |
| --- | --- |
| 25 December morning | App, location and calls on two real phones. This comes first so the demo works on web and mobile together. |
| 25 December | CU-075, then CU-123. |
| 26 December before 6 pm | CU-060, then the expense stories only if the preceding work is merged. |

No new features after 6 pm on 26 December. Bug fixes only on 27 December,
with the 1 pm freeze and rehearsals retained. Demo: 28 December.
CU-108 icon/splash belongs to Mohan; no separate new deadline was supplied.

## CU-075: poll closure

Approved. Reviewer: Niviya.

- The poll creator or circle owner may close early only while still an active
  member. Otherwise the poll closes automatically at `closesAt`.
- The server chooses the option with the most votes. A tie displays **Tie**
  and the tied options. Nobody selects a winner from a tie; start a new poll
  if needed. Zero votes displays **No votes**, with no winner.
- Results are final: no reopening, vote changes or result changes. Lock the
  poll while closing so a late vote cannot enter. Votes by people who left
  still count.
- Notify current members once each, immediately after closing. Skip the
  person who closed manually. Use the in-app inbox and a live update; opening
  the notification opens the poll. No email or push in this task.
- A poll that expired before this feature was deployed closes silently.
- Add `POST /groups/{groupId}/polls/{pollId}/close` with an idempotency key.
  Return `closedAt`, `result` (`winner`, `tie`, `no_votes`) and
  `winnerOptionId`. Add a `poll.closed` event.
- Inbox delivery depends on **Pavi's member-list RPC**. Build closing and live
  updates first. Do not implement that RPC or claim inbox delivery while the
  dependency is unavailable.

The earlier proposal for choosing a tied winner and a `poll.winner.selected`
event is rejected by these rules. Do not add either behavior.

## CU-123: poll screens

Reviewer: Pavi. Web and mobile provide list, create, vote, results and close,
with a close confirmation. Required states: loading, empty, error, open and
closed with winner, tie or no votes. This is a separate branch/task after
CU-075; it uses the approved closure behavior above.

## CU-060: event from a winner

Reviewer: Niviya. This is a separate step after closing.

- Any member permitted to create events can use it.
- Prefill the editable title from the poll question and the place from the
  winner. The user enters the date/time and may change everything.
- Default timezone: the device timezone. Default reminder: 60 minutes before.
- Nothing is created until the user presses Create. Allow one event per poll.
- Show no event-creation button for a tie or no votes.

## Expense stories

Reviewer: Nandha. After the preceding work is merged, implement in this order:

1. **APP-US-032 edit/delete:** expense creator or circle owner. Lock an expense
   once any later settlement exists in that circle, pending or confirmed.
   Correct mistakes with a new expense. Keep deleted expenses in history.
2. **APP-US-035 reminders:** the person owed may remind the person who owes,
   at most once every 24 hours. Inbox only.
   Mohan approved the API/event contracts, shared Expenses UI and Notifications
   consumer changes. Enforce the 24-hour limit per circle and sender/recipient
   pair. Reuse the current ledger's suggested payment pairs to verify who owes
   whom, and keep repeated requests safe with an idempotency key.
3. **APP-US-034 teacher split:** a teacher divides a cost among selected
   students in a school group, equally or by amount.
   Mohan approved the teacher-split API contract, private Groups school/student
   check and shared Expenses/Class screen controls. Teacher status must be
   checked through Identity, and selected students must be current joined
   members of the school's email roster, matching the existing Classes flow.
4. **APP-US-033 parent payment:** a student requests it and a linked parent
   approves/declines. It records payment only; no real money moves. Parent
   links are a prerequisite.
   Mohan confirmed that approval records a pending payment from the student to
   the person owed. Balances change only after that person confirms receipt,
   using the existing settlement flow. Mohan approved the API contracts,
   shared screens and private guardian lookup changes needed for this task.

These are approved future tasks, not implemented by this documentation update.

## Other owners and holds

| Area | Approved direction |
| --- | --- |
| Events | Niviya owns announcements, reminders and recommended places. Event edit/cancel has no implementation/API: do not start it. |
| Location | Pavi owns arrival alerts and teacher tracking, and confirms radius, accuracy and consent before building. |
| Family/school/export/deletion/retention | Nandha writes the remaining rules first. Do not start those stories. Existing approved guardian/linking work is retained. |
| Calls | Nandha owns one-to-one/reconnect work. Demo decision: 25 December noon. |
| Admin | Niviya owns users, groups and reports. |
| Design | Mohan: CU-108 icon/splash. Niviya: CU-107 design/accessibility checks. |
| S3 and DevOps | On hold. The demo uses local storage. Preserve completed adapters and evidence; do not resume AWS deployment/acceptance or request static keys. |

## Tracker rules

- CU-074: Implemented (local), merged to release Yes, PR #80.
- Expense, photo-delete and folder rows use Implemented (local) and verified
  merged PR links, preserving remaining criteria and the relevant test evidence.
- Android rows remain Partially implemented until physical-phone acceptance
  passes. An export, emulator or browser width is not a phone pass.
- Use Done only after full acceptance. Record the PR link, tests and anything
  missing per task. Never infer review approval solely from a merge.

If implementation conflicts with an approved rule, tell Mohan/Nandha before
coding a different rule. Necessary changes already approved here do not need
the same permission asked again. New scope still requires agreement.
