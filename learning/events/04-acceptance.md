# Try the Events screens

Start Docker and run `pnpm local:up` at the repository root if the app is stopped. Leave the terminal open.

1. Open [the local dashboard](http://localhost:5175) and [the member app](http://localhost:5173). Use a local member email, select **Request code**, read the code privately in the dashboard and select **Verify and sign in**.
2. Choose **My circles**, then **Open circle**. In a disposable circle, check that a forming card explains the membership requirement. Invite enough demo members to reach **active** (three in the tested policy). Events appears below the circle cards. A fresh active circle shows **No events yet**.
3. Choose **New event**. Submit the empty form to check validation. Enter **Picnic by the lake**, **Lakeside gardens**, 16 January 2027 and 12:30. Select **Create event**. The detail should open once. In India this corresponds to 07:00 UTC. Switch the browser timezone to UTC and reopen the event to compare.
4. On this new event select **Yes**, **No**, then **Maybe**. With one participant, totals in that order should move from 1/0/0 to 0/1/0 to 0/0/1. Refresh, sign in again and open the event from the list. Check that Maybe still shows 1.
5. Add five more events at different times. **Load more events** should extend the first five rows to six without repeating a row. Repeat at a narrow window width.
6. With four members, remove one test member from the owner profile. The remaining three should still see Events. The removed member must lose access even after refresh. With three members before removal the circle returns to forming, which tests a different condition.

## Personal browser results on 24 December 2026

Niviya confirmed three demo sign-ins, circle creation, invitations, activation, visibility, empty state, title validation, creation and details. Switching Yes, No and Maybe worked. Two members produced totals of 1, 0 and 1. Two events appeared in chronological order in IST. Details fit 297 × 642 and creation fit 440 × 956. The removed member lost the circle. The owner saw two remaining members and the forming explanation.

These observations came from the personal preview before reconciliation. The automated checks below provide separate evidence. Native runtime and Start call remain pending.

## Automated verification

Rechecked on 24 December against the reconciled release. The browser now
handles both restored sessions and a fresh sign-in. It changes the Chrome
time zone before reopening the same event and checks 07:00 UTC. On the
phone-width details screen, Maybe still shows one after the time change.

From PowerShell in the repository root with the local app stopped, run the following in a fresh shell. Close that shell afterwards so the test flags do not affect a normal launch.

```powershell
$env:NODE_ENV = 'test'
$env:CU122_ACCEPTANCE = '1'
pnpm local:up
```

Chrome passed against local APISIX and PostgreSQL. The test created an event, dropped the response and confirmed that resubmission returned the original ID. It checked UTC conversion, RSVP changes, refresh, details, pagination and actual member removal with a 403. Injected 503 responses covered RSVP, pagination, cancelling a failed create and list recovery. A simulated 401 cleared the details. The screen fit widths of 320, 390, 768 and 1360 pixels.

[Empty](screens/empty.png) · [Create](screens/create.png) · [Desktop list](screens/list-1360.png) · [Phone list](screens/list-390.png) · [Narrow details](screens/details-320.png)

The screenshots show synthetic browser data. The phone widths test responsive web layout. Expo exported Android and iOS bundles. Native device acceptance is still pending.
