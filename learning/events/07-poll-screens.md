# 07. Poll screens

Previous: [Create and vote in group polls](05-polls.md) · [Index](README.md)

CU-123 adds poll screens to the member web and mobile apps. The screens use the
create, list, detail and vote APIs from lesson 05. Closing requires
[PR 83](https://github.com/Nandha1306/CircleUp/pull/83), which supplies the close
route and final result fields. This screen branch does not include that
backend change. Until it is available, closing can return an unavailable error.

## Before and after

| Before | After |
| --- | --- |
| Members could use the poll API directly | Members can open polls from an active circle |
| Each client would have to manage requests | Both screens share validation, request state and retry handling |
| A deadline could expire before results were saved | The screen stops voting and shows that final results are pending |

The web screen uses the same-origin gateway. The native login shell uses the
configured gateway. The alternate direct-service mobile host uses
`EXPO_PUBLIC_EVENTS_ORIGIN` for Events, defaulting to the local port 8110.

## Build the request

[Poll model](../../packages/polls-ui/model.ts) defines a TypeScript type for
the values sent when creating a poll. A type describes the shape of a value
while the program is checked.

```ts
export type PollInput = {
  question: string;
  options: string[];
  closesAt: string;
};
```

The brackets in `string[]` mean an array of strings. For example, the question
can be “Where?” and the options can be Park and Cafe. The closing time is a UTC
timestamp with milliseconds. The form starts with local date and time fields.

```ts
const question = draft.question.trim();
const options = draft.options.map(value => value.trim());
```

`trim` removes surrounding spaces. The arrow function passed to `map` runs
once per option and returns a new array. The validator checks lengths, rejects
empty values and compares normalized labels for duplicates. It checks the
local date components after constructing a Date to catch invalid dates and
times. The closing time must be in the future.

## Requests and screen state

[Shared screen state](../../packages/polls-ui/usePolls.ts) uses a React hook.
A hook is a function that can hold state across renders. A render updates the
visible screen when state changes.

```ts
const fingerprint = JSON.stringify(input);
let receipt = keys.current.get(operation);
if (!receipt || receipt.fingerprint !== fingerprint) {
  receipt = { fingerprint, key: makeKey() };
  keys.current.set(operation, receipt);
}
```

A fingerprint here is the serialized request input. The map stores a key for
each pending operation. If a connection fails after the server may have
accepted a request, retrying unchanged input keeps the same key. Changing the
input creates a new key. A confirmed success removes the saved key.

```ts
writing.current = controller;
reading.current?.abort();
```

The ref holds the current write immediately, so a second tap cannot start
another write before React renders. The question mark calls `abort` only when
a read controller exists. Cancelling an older read prevents its response
from replacing the new vote or result. A successful write refreshes the
loaded pages and selected poll. A live version change does the same.

The API obtains the latest token through the member session for each request.
Changing circles or sessions unmounts the old panel and cancels its work.
An access denial clears protected data. A close denial triggers a fresh
membership read because an ordinary member may lack permission to close while
still having access to the poll.

The session can reject before an HTTP request is sent. The API converts
credential errors with status 401 or 403 to a safe error:

```ts
if (status === 401 || status === 403) throw new PollRequestError(status, true);
```

The second value marks a credential failure. The screen clears saved poll
data and asks the member to sign in again. A server 403 on a close request
can instead mean the member lacks permission to close, so the screen checks
membership again. Cancelled requests remain cancelled.

## Results and confirmation

`canVote` checks both the server state and the local deadline. A timer wakes
the screen at the nearest deadline. Only the server can finalize a result.
The screen shows the server's winner, tied option labels or No votes after
closure. There is no action to choose a tied winner or reopen a poll.

The [web screen](../../apps/web/features/GroupPolls.tsx) and
[native screen](../../apps/mobile/features/GroupPolls.tsx) ask for confirmation
before sending a close request. Cancel sends no request. The server checks
whether the active member is the creator or circle owner. The poll response
does not identify the creator, so the screen explains the rule and handles
a denied request.

## Try the checks

```text
pnpm exec vitest run tests/polls-ui.test.ts
node tests/acceptance/polls-browser.mjs
```

The browser test uses synthetic HTTP responses and Chrome at desktop and
phone widths. It covers loading, empty and error states, creation, retry,
voting, confirmation, final results, pagination and access changes. A browser
fixture also rejects session access after a poll loads to check that its
details disappear. A browser
width check does not verify a physical phone. Gateway integration also needs
the closing backend from PR 83.

Rendered component fixtures with synthetic data:

![Desktop poll result fixture](images/cu123-polls-desktop.png)

![Phone-width browser poll result fixture](images/cu123-polls-mobile-width.png)

### Verification recorded on 24 December 2026

On `feat/cu-123-poll-screens`, created from release `61467e3`:

- `pnpm check` passed after final review fixes: 598 tests passed, 224 skipped. Lint, web/native
  TypeScript checks, contracts (90 paths and 27 event examples), server
  compilation and web/admin production builds passed. Optional integration
  suites that were skipped are not claimed as passing.
- The eight focused poll model/API tests passed. The Chrome component journey
  passed at 1280px and 390px using the actual poll CSS and synthetic HTTP.
  It checks stable create retries, an older read racing a vote, close
  confirmation/cancellation, permission denial, separate immutable winner,
  tie and no-votes fixtures, live refresh, pagination and access revocation.
  Plain session-renewal failures with status 401/403 clear previously loaded
  data and ask for sign-in. Maximum-length unbroken questions/options wrap
  within both layouts; the browser journey checks horizontal overflow.
  The rendered layouts were also inspected visually.
- `pnpm --filter @circleup/mobile exec expo export --platform android
  --max-workers 1 --output-dir ../../.tmp/cu123-android-export` passed after
  the alternate host's Events origin and credential-denial corrections. This verifies a JavaScript
  bundle, not an installable Android application or physical-device behavior.

Full UI integration with the closing backend still requires PR 83 to be
merged and available through the gateway. Physical-phone acceptance and
Pavi's CU-123 review remain pending. Pavi's member-list RPC is a dependency
of CU-075 inbox delivery, not of these poll screens. No backend or contract
changes are included in this branch.

Try tracing a failed create request. Which key is used when you retry without
changing the question? What happens when you edit an option first?
