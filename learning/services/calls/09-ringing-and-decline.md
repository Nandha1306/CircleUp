# 09. Ringing and decline

Previous: [Web screen](08-web-client.md) · [Index](README.md) · Next: [LiveKit webhooks](10-livekit-webhooks.md)

Task: CU-034.

## Before and after

| Before | Now |
| --- | --- |
| An incoming call was visible only inside its open circle | A ringing bar with sound shows on every page of the web app |
| "Dismiss" hid the call in one tab | **Decline** is saved, so all tabs and devices of that person go quiet |
| The caller did not know about a "no" | The caller sees "1 person declined." |
| "The call ended." when nobody came | "No one joined the call." |

Already there: the 60 second limit for an unanswered call and the maximum call
length ([Sweeper](05-sweeper-and-ending.md)).

## The flow

Asha starts a call in "Football team". Ravi has the app open on two tabs.

1. Calls saves the call and queues `call.ringing`.
2. Realtime tells both tabs that something changed in the circle.
3. Each tab asks Calls for the call, decides "this rings for me", and rings.
4. Ravi presses **Decline** in tab 1. It goes quiet at once and sends `POST …/decline`.
5. Calls saves the answer and queues `call.changed`.
6. Tab 2 asks again, sees `response: "declined"` and stops. Asha sees the count.

The event carries no answer, only "ask again". So the database stays the one truth.

## Who is rung?

From [model.ts](../../../packages/calls-ui/model.ts):

```ts
export function isRinging(call: Call, selfId: string, now = Date.now()): boolean {
  return call.status !== 'ended'
    && call.startedBy !== selfId
    && call.response === 'none'
    && now < Date.parse(call.ringsUntil);
}
```

- `a && b` is true only if both are true, so every line must hold.
- `now = Date.now()` is a **default value**: callers may leave it out, and tests pass a fixed time.
- `status` may be `active`. When Mina answers, Ravi must still be rung.

`response` is the answer of the person asking: `none`, `joined`, `left` or
`declined`. Two people get different values for the same call.

## Saving a "no"

From [calls.ts](../../../services/calls/src/calls.ts):

```ts
const declined = await db.query(
  'INSERT INTO call_declines(call_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
  [call.id, actor.userId],
);

// A repeated press changes nothing, so nobody needs to hear about it.
if (declined.rowCount) await queueEvent(db, 'call.changed', call, input.requestId);
```

The table's primary key is `(call_id, user_id)`, so one person has at most one
"no". `ON CONFLICT DO NOTHING` skips a repeat, and `rowCount` is then 0.

Why a separate table and not `call_participants`? That table means "was in the
call". `endIfEmpty` counts its rows, so a decline there could end a live call.

| Situation | Answer |
| --- | --- |
| Decline while in the call | 409 `ALREADY_IN_CALL`: leave instead |
| Decline after the call ended | 204, nothing to do |
| Join after declining | allowed; the "no" is deleted |
| Not a member | 403 |

## Watching all circles

[ringer.ts](../../../packages/calls-ui/ringer.ts) has no React in it. It opens
**one** live-update connection for up to 32 circles and keeps the latest call of
each. Every 30 seconds it checks for new circles.

It also checks at once when the circles screen sees the list of active circles change.
Before, a call made just after a circle became active could be missed for up to 30
seconds. [Groups.tsx](../../../packages/groups-ui/Groups.tsx) now reports the change:

```ts
useEffect(() => {
  if (activeIds) circlesChanged?.();
}, [activeIds, circlesChanged]);
```

`activeIds` is one text with all active circle ids, such as `"a,b"`. React runs the
effect only when that text changes. `?.()` calls the function only if the app passed one.

```ts
if (this.checking) {
  this.checkAgain = true;
  return;
}
```

A change can arrive while an older list is still being read. The ringer then remembers
to read the list once more, so the new circle is not lost.

A member still waits for the 30-second check if they are on another page, do not have
that new circle open while it fills up, or have just left their only active circle.

```ts
} catch (error) {
  const refused = error instanceof CallError && [403, 404].includes(error.status);
  if (!refused) {
    this.unread.add(groupId);
    return;
  }
}
```

If Calls is down, the failure is remembered and tried again later. If we threw
the error instead, the live-update client would reconnect again and again, and
could use up the person's connection limit. Then the circle screen would stop
updating too.

```ts
// An older answer must not overwrite a newer one.
if (signal.aborted || read !== this.reads.get(groupId) || !this.circles.has(groupId)) return;
```

Two reads can overlap. Each gets a number, and only the newest may be saved.

## Answering from another page

1. The bar calls `answer`. [CallRinging.tsx](../../../apps/web/features/CallRinging.tsx) remembers the circle and call.
2. The app moves to My circles, and `openGroup` opens the right circle.
3. The call screen sees `answering` and joins **that** call id. If it is already over, it says so and never joins a different call.

CallRinging uses a React **context**: a value that any screen below it can read
without passing it through each one.

## The sound

[ringtone.ts](../../../packages/calls-ui/ringtone.ts) makes two notes in the
browser, so there is no sound file. Browsers block sound until the person has
clicked something on the page. The bar still shows then. There is no sound
while the person is in another call.

## Limits

| Today | Change it when |
| --- | --- |
| Rings only while the web app is open; no missed-call message | push notifications are built (CU-121, CU-138) |
| The phone rings only while the app is open ([lesson 12](12-mobile-calls.md#ringing-on-every-screen)) | push notifications are connected |
| If everyone declines, the call still waits until 60 s or until the caller leaves | Groups sends the member count with a membership check |
| A person or browser that lost access may wait up to 30 s to reconnect | shorter checks are worth the extra load |

## Upgrade order

1. Realtime first. An older one does not know `call.changed`.
2. `pnpm calls:migrate`, which adds `call_declines`.
3. Calls, then the web app. The new web app needs the new call fields.

## Tests

On Android, PhoneRinging uses AppState to cancel vibration as soon as the app
leaves the active state. Calls received in the background remain quiet. On
return, the client checks the call deadline before starting vibration again.
The native component tests cover these transitions with a mocked vibration API.
Physical vibration and Android lifecycle behavior require device verification.

```tsx
const [active, setActive] = useState(AppState.currentState === 'active');
const subscription = AppState.addEventListener('change', next => {
  if (next !== 'active') Vibration.cancel();
  setActive(next === 'active');
});
```

`AppState` reports whether Android has this app in the foreground. The listener
cancels vibration immediately, then updates React's boolean state so the effect
cannot start it again while the app is hidden. Removing the subscription during
cleanup prevents an old screen from receiving later events. Before restarting
on resume, `isRinging(call, userId)` checks that the call is still addressed to
this member, is still ringing and has not passed its deadline.

On 27 December, an I2304 physical phone reproduced the original defect: Android
reported CircleUp's repeating vibration still running after Home. After the
fix, foreground vibration still ran, while Home and Decline stopped it. The
user confirmed the foreground sensation. These checks used a synthetic API
caller and real local HTTPS authorization; they do not establish background
push notifications or Android-to-Android media acceptance. See the
[latest phone record](../../../docs%20v2/evidence/mohan/cu127-latest-phone-pass.json).

- [calls-db.test.ts](../../../tests/calls-db.test.ts): three devices declining at once, changing one's mind, outsiders, ended calls.
- [calls-ui.test.ts](../../../tests/calls-ui.test.ts): who rings, time running out, outages, reconnecting, the 32 circle limit.
- [calls-web.test.ts](../../../tests/calls-web.test.ts): real Chrome windows. Rings on the Notifications page, declines in a second tab, then answers and joins. Passed locally on 23 Dec 2026. The ring sound itself was not checked.

Troubleshooting: the call shows but there is no sound → click once in the page.
Nothing rings → is the circle "active", and is `calls:publish` running?
`/readyz` says `not_ready` → run `pnpm calls:migrate`.

Exercise: ring for 45 seconds instead of 60. Which one value do you change, and why is one enough?

Interview questions:

- Why does the event say only "something changed" and not who declined?
- Why must a decline not be stored as a participant?
- Why does the bar go quiet before the server answers?
