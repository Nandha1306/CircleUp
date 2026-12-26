# 08. Create an event from a poll winner

Previous [Poll screens](07-poll-screens.md) · [Events index](README.md)

## Before and after

| Before | After |
| --- | --- |
| A closed poll displayed its result | A unique winner offers a separate event draft |
| Members entered event details separately | The draft copies the question and winning label |
| Event creation used an idempotency key | A poll lock and unique index also prevent two members creating from one poll |

The user can change every field. The date and time start empty. The device
timezone and a 60-minute reminder are defaults. Opening and cancelling the
draft send no create request. Poll questions can reach 200 characters while
event titles accept 120. The form keeps the whole question so the user can
shorten it.

## Choose the winner

[The shared helper](../../packages/events-ui/winner.ts) checks the final result.

```ts
if (poll.state !== 'closed' || !poll.closedAt || poll.result !== 'winner' || !poll.winnerOptionId) return;
return poll.options.find(option => option.id === poll.winnerOptionId);
```

The vertical bars mean “or.” If any condition is true, the function returns
without a value. `find` returns the matching option, or no value if the option
is missing. The screen shows the action only when an option exists.

## Convert the entered time

`zonedStart` reads the date and time as clock values in the chosen IANA timezone.
It checks real calendar dates and finds UTC instants that display those values
in that zone. A daylight saving gap has no matching instant and is rejected.
For a repeated hour the earlier instant is used. For example, noon in Kolkata
on 29 February 2028 becomes 06:30 UTC. Editing the timezone changes the
conversion as well as the saved timezone.

## Send and retry

[The shared hook](../../packages/events-ui/useWinnerEvent.ts) keeps a request key
for the current draft. Changing a field clears the key. A failed request can
be retried with the same key. A synchronous reference prevents two submissions
while the request is running. Leaving the screen aborts pending work. An
access denial clears the draft and refreshes the poll view.

```ts
const fingerprint = JSON.stringify(input);
if (receipt.current?.fingerprint !== fingerprint) receipt.current = { fingerprint, key: makeKey() };
```

A fingerprint here is the serialized request. The reference keeps the key
between renders. The server still checks membership on every request.

## Save the link

[The repository](../../services/events/src/repository.ts) locks the group poll
before checking for an existing event.

```ts
const poll = await client.query<{ closed_at: string | null; final_result: string | null; winner_option_id: string | null }>(
  'SELECT closed_at,final_result,winner_option_id FROM group_polls WHERE id=$1 AND group_id=$2 FOR UPDATE',
  [details.sourcePollId, groupId],
);
```

The question marks in TypeScript elsewhere mark optional values. Here
`$1` and `$2` are SQL parameters supplied in array order. `FOR UPDATE` makes
another transaction wait for this poll. The server verifies the closed winner
under that lock, then replays a matching receipt if one already exists. A new
creation checks for an existing linked event before inserting the event and
receipt in one transaction.
[Migration 006](../../services/events/migrations/006_poll_event.sql) adds the
nullable foreign key and unique index. Existing ordinary events keep their
previous request hashes and defaults.

A missing or foreign poll returns 404. A non-winning poll or a second creation
returns 409. Editing event fields is allowed. No automatic creation, notification
consumer or event edit endpoint is added.

## Verify

Run `pnpm exec vitest run tests/winner-event.test.ts tests/winner-event-routes.test.ts services/events/src/repository.test.ts`.
For database tests set EVENTS_DB_TEST=1 and EVENTS_TEST_URL privately to a
disposable PostgreSQL database. Run `node tests/acceptance/winner-event-browser.mjs`
with Chrome installed for the synthetic desktop and phone-width screen checks.
Native device acceptance needs a physical device. The reminder value is saved
as part of the event and uses Niviya's existing reminder schedule and delivery
flow from CU-142; CU-060 does not introduce a second reminder worker.

The real local gateway/browser scenario runs with `CU060_ACCEPTANCE=1` and
`NODE_ENV=test` before `pnpm local:up`. It uses disposable synthetic accounts,
the actual web app and APISIX with Identity, Groups, Events and PostgreSQL.
It checks denied/missing/non-winning poll links, one-event concurrency,
retries, current membership, edited fields, reminder defaults and the source
link in reads. The browser opens and cancels a draft without creating an
event, then changes every field and submits. This verifies a local journey;
staging and physical phones still require their own acceptance.

Phone-width screenshots from this actual local gateway scenario:

![Edited event draft through the local gateway](images/cu060-gateway-draft-390.png)

![Created event through the local gateway](images/cu060-gateway-created-390.png)

### Verification recorded on 25 December 2026

Branch `feat/cu-060-event-from-poll-winner` is based on release `277d93e`,
which already contains CU-075 and CU-123. Verification passed:

- `pnpm check`: 657 tests passed, 255 skipped; lint, web/native TypeScript,
  contracts (101 paths and 28 event examples), server compilation and
  web/admin production builds passed. Skipped optional integration suites
  are not claimed as passing.
- Focused PostgreSQL, route and form tests: 20 passed across three files.
  Database checks include winner eligibility, eight concurrent attempts
  producing one event, source normalization, retries, ordinary event
  regression, foreign-key/unique checks and rollback after receipt failure.
- `node tests/acceptance/winner-event-browser.mjs`: passed at 1280px and
  390px with actual component CSS and synthetic HTTP responses. It covers
  editable prefills, defaults, cancel, retry keys, double submission,
  non-winning states, long titles, duplicate conflicts, access denial and
  cancellation during an account switch.
- `CU060_ACCEPTANCE=1 NODE_ENV=test pnpm local:up`: passed with actual local
  services and the web app through APISIX. The edited London timezone was
  converted to the correct UTC instant, the chosen reminder/source persisted,
  and cancellation created no row. A removed member could not replay a
  previously successful creation. Both screenshots above were inspected.
- Android bundle export passed (959 modules), and the Events Docker image
  `circleup-events:cu060` built successfully. Test services were stopped
  afterward. A bundle export does not establish physical-phone acceptance.

Apply all existing Events migrations through 005 (including CU-142 reminders), then
`006_poll_event.sql`, before starting this Events code. The local launcher
does this automatically. Migration 006 preserves ordinary event rows; retain
the source link and unique index during rollback so the one-event rule stays
enforced. Physical-phone/staging acceptance and Niviya's peer review remain
pending.

### Final verification after release integration

CU-060 was committed as `1bc8d5f`, then release `080ca11` was integrated in
`2cd2d4b`. This preserves CU-142's existing reminder scheduling and updates
the poll-link migration to 006 so it follows `005_reminders.sql`.

Final checks on Node 24.24.0 passed:

- `pnpm check`: 662 tests passed, 264 skipped; lint, web/native TypeScript,
  101 API paths and 28 event examples, server compilation and web/admin
  production builds passed. Optional skipped suites remain unverified here.
- Focused PostgreSQL, route and form checks: 24 passed. In addition to
  one-event concurrency and rollback, a linked event creates one reminder
  schedule even after retry, and an explicit empty reminder creates none.
  A failed receipt rolls back both the event and reminder schedule.
- The real local gateway and browser journey passed again against the
  merged code. Android bundle export and the Events image build also passed.
  Disposable test services were stopped afterward.

No remaining code dependency was found. Physical-phone/staging acceptance,
CI and Niviya's peer review remain pending before full acceptance.
