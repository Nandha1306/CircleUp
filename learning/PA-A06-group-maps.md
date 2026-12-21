# PA-A06 · Try the group map

This local exercise uses an imaginary park and three synthetic locations. It never
requests GPS permission or contacts a tile provider. Use only the local accounts.
A point belongs to a timed share. A pin has its own lifetime, so stopping a share
leaves the pin visible to authorized members.

## Start the demo

Follow the [Location setup](../services/location/README.md) first, including migration 002.
Run pnpm dev groups and pnpm dev location in separate PowerShell windows with their
database settings. Check /readyz on ports 8102 and 8105. From the root run pnpm web
and open http://localhost:5173 in two windows. Select an active test group with
at least three members. In the second window switch to User 2 and select the same group.

For Android, connect an authorized development phone, run the following in PowerShell
and open the project in Expo Go.

```powershell
$env:Path += ";$env:LOCALAPPDATA\Android\Sdk\platform-tools"
adb devices
adb reverse tcp:8102 tcp:8102
adb reverse tcp:8105 tcp:8105
adb reverse tcp:8081 tcp:8081
pnpm mobile
```

## Verify with two members

1. As User 1 choose Garden, press Share demo point and cancel. No new share should appear.
2. Confirm a share. User 2 should see a blue 1 at Garden. Send a new point at East bridge.
3. Post a pin at West gate. Stop sharing. The blue marker disappears and the orange P remains.
4. Start another share and allow 60 seconds for expiry. Check both clients again.
5. In a disposable group, remove the viewing member. Their map should clear, including pins.
   A 403 means membership, minimum group size or sharing policy denied access.
6. Background the app and reopen it. Old markers must stay hidden until a fresh snapshot succeeds.

## How the code works

Groups mounts Location for the selected active group. Switching accounts or groups
creates a new component. packages/location-ui/Location.tsx handles consent, posts
one simulated point at a time, and reads a fresh snapshot two seconds after the
previous response. A request counter discards stale responses. Hidden screens and
failed reads clear their data. Stop calls DELETE. Closing the app does not cancel
the server session, which expires after 60 seconds.

model.ts converts coordinates into percentages inside the park. The two Park.tsx
renderers use the same marker logic. Points outside the park appear in the list.
Run pnpm check with GROUPS_TEST_URL set to include the database tests.

## Remaining integration

Replace polling with authorized realtime events and keep the snapshot for reconnects.
Coordinate native permission handling with Mohan and socket integration with Nandha.
Real maps, authenticated device positions and Android device acceptance remain open.
