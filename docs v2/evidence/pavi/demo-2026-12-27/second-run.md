# Second run: remaining browser checks and timings, 27 December 2026

**Release:** `9110cde` · **Time:** 09:46 to 10:12 IST · **Device:** one Windows 11 laptop

These are automated runs in real Chrome against the local app, with test accounts, fake
microphones and made-up positions. Nobody checked them by hand, and no phone was used.

## Results

| Task | Result | What happened |
|---|---|---|
| 2. Recommended places | PASS | An admin added two places. A member picked one and the event kept it. "Places near me" listed the closest first (160 m, then 78.5 km) |
| 3. Event setting | PASS | With events off, a new event was refused: "New events and announcements are turned off right now." With events on, it was created |
| 3. Regions and organizations | PASS | Both new names were suggested on the Events, Calls, Groups and Location settings |
| Admin rule change without a restart | PASS | The event setting applied about one second after saving, on the same running server |
| 5. Browser notices | PASS | Closing a poll from another account showed a Chrome notice |
| 6. Block and unblock | PASS | One-to-one calls were refused both ways. The blocker got no notice and another member did. All three stayed in the circle. After unblocking, the notice and the call worked |
| Keyboard only | PASS | Sign-in, Home, My circles, an open circle, Memories and Notifications: every control was reachable with a visible focus. No screen reader was used |

## Timings (20 tries each)

| Target | Median | Slowest | Within target |
|---|---|---|---|
| New member appears in under 2 s | 1.0 s | 2.2 s | 18 of 20, **target missed** |
| Location update in under 3 s | 0.8 s | 2.9 s | 20 of 20, in browsers only. The target needs phones |
| Call connects in under 5 s, after Answer | 1.4 s | 2.0 s | 20 of 20 |
| Call starts ringing | 1.4 s | 2.5 s | No separate target |

The location time ends when the other member's account can read the new position from the server. Every
sample is in [part-b-timings.json](part-b-timings.json). The 10 MB photo on 4G was not
measured, because it needs a phone.

## pnpm check (each step run separately)

| Step | Result |
|---|---|
| Lint, types, contracts, build | PASS |
| Tests | 803 passed, **2 failed**, 343 skipped because they need extra setup |

The two failures were in `tests/expense-events.test.ts` and
`tests/identity-brevo-integration.test.ts`. One ran past its 5-second limit and the other got
no output from a worker it started. Both passed twice when run alone, so a busy laptop is
the likely cause. A clean full run is still needed.

## Attempts that failed first

[All attempts](second-run-attempts.json) are kept, including failures. We traced those to
the test script, except for one real limit: the app looks for new circles every 30 seconds,
so the **Answer** bar can miss a call made just after a circle becomes active.

## Screens

- [Places near me](NB-places-near-me.png)
- [Events turned off](NB-events-off.png)
- [Regions and organizations](NB-regions-orgs.png)
- [Browser notices on](NB-browser-notices-on.png)
- [Member blocked](NB-blocked.png)
