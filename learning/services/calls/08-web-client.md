# 08. The web call screen

Previous: [Tests and interview](07-tests-limits-interview.md) · [Index](README.md) · Next: [Ringing and decline](09-ringing-and-decline.md)

## The pieces

| File | Job |
| --- | --- |
| [model.ts](../../../packages/calls-ui/model.ts) | types; what a "room" can do |
| [api.ts](../../../packages/calls-ui/api.ts) | authenticated requests to port 8109 |
| [controller.ts](../../../packages/calls-ui/controller.ts) | the logic; no React, no browser |
| [web-room.ts](../../../packages/calls-ui/web-room.ts) | LiveKit in the browser |
| [Calls.tsx](../../../packages/calls-ui/Calls.tsx) | what you see |
| [GroupCalls.tsx](../../../apps/web/features/GroupCalls.tsx) | plugs it into the web app |

Only the real member web app passes `Calls` to the circle screen. The local demo
and mobile show nothing about calls, so nothing pretends to work.

## State diagram

```
loading --> idle --Start/Join--> connecting --> in-call <--> reconnecting
             ^                       |             |
             +------ refused --------+             |
             +------ leave, end, ended, denied ----+
```

## React words

A **hook** is a function starting with `use` that adds memory or side effects to
a component. `useState` remembers a value. `useEffect` runs after the screen is
drawn, and the function it returns is the **cleanup**, run when the component
goes away. `useMemo` reuses a value until its inputs change.
`useSyncExternalStore` redraws when an object outside React changes.

```ts
/** The call area of one circle. The parent must key it by group. */
export function Calls({ api, createRoom, members, selfId, version }: {
  api: CallApi;
  createRoom: RoomFactory;
  members: CallMember[];
  selfId: string;
  version: number;
}) {
  const [controller, setController] = useState<CallController>();

  useEffect(() => {
    const next = new CallController(api, createRoom);
    setController(next);

    /** Check again when the user comes back to the tab. */
    const focus = () => { void next.refresh(); };
    /** Leave while the page is closing; the server sweeper is the backup. */
    const hide = () => { void next.leave(true); };
    window.addEventListener('focus', focus);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', focus);

    return () => {
      window.removeEventListener('focus', focus);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', focus);
      next.dispose();
    };
  }, [api, createRoom]);

  // The version rises with every live group update, including call start and end.
  useEffect(() => { void controller?.refresh(); }, [controller, version]);

  return controller
    ? <CallPanel controller={controller} members={members} selfId={selfId} />
    : null;
}
```

`version` increases whenever the live connection delivers a group update
(including `call.ringing`, `call.changed` and `call.ended`), so the screen asks again.

## Joining

```ts
  /** Get a new grant, connect, and then turn on the microphone and camera. */
  async join(): Promise<void> {
    const call = this.state.call;

    if (this.disposed || this.state.busy || this.joinedId || !call) return;

    const attempt = ++this.attempt;
    /** True when the user left, or the screen closed, while we were waiting. */
    const stale = () => attempt !== this.attempt || this.disposed;
    this.set({ busy: true, phase: 'connecting', notice: '' });
    let room: CallRoom | undefined;

    try {
      const grant = await this.api.join(call.id);

      // The server has recorded us by now, so a cancelled join must still leave.
      if (stale()) return this.abandon(call.id);

      room = await this.createRoom({
        changed: () => { if (!stale()) this.sync(); },
        reconnecting: () => { if (!stale()) this.set({ phase: 'reconnecting' }); },
        reconnected: () => { if (!stale()) this.set({ phase: 'in-call' }); },
        // A failed connect also reports this; the catch below handles that case.
        disconnected: () => { if (!stale() && this.joinedId) void this.lost(); },
      });
      if (stale()) return this.abandon(call.id, room);

      this.room = room;
      await room.connect(grant.signalingUrl, grant.token);
      if (stale()) return this.abandon(call.id, room);
    } catch (error) {
      if (stale()) return this.abandon(call.id, room);

      this.room = undefined;
      await room?.disconnect().catch(() => {});
      // A CallError means the server refused; anything else is the media connection.
      const notice = error instanceof CallError ? noticeOf(error) : 'connect_failed';
      if (!(error instanceof CallError)) await this.api.leave(call.id).catch(() => {});
      this.set({
        busy: false,
        phase: 'idle',
        notice,
        call: notice === 'ended' ? undefined : call,
      });
      return;
    }

    this.joinedId = call.id;
    this.set({ busy: false, phase: 'in-call' });
    this.sync();
    // A refused microphone or camera still leaves the user able to listen.
    await this.media('microphone', true);
    if (call.mode === 'video' && !stale()) await this.media('camera', true);
  }
```

Every `await` is a pause in which the user may leave or switch circles. `attempt`
is a counter: if it changed, this join is **stale** and must be undone.

## Loading LiveKit only when needed

```ts
/** Create a browser room; the LiveKit SDK is downloaded only when a call is joined. */
export const createWebRoom: RoomFactory = async events => {
  const { Room, RoomEvent, Track, createLocalAudioTrack, createLocalVideoTrack } = await import('livekit-client');
  const room = new Room();
  let microphone: LocalAudioTrack | undefined;
  let camera: LocalVideoTrack | undefined;
  let closed = false;
```

`await import(...)` downloads the library at that moment. The build puts it in
its own file, so people who never call do not download it.

## Microphone and camera tracks

A **track** is one live source (your microphone or camera). It keeps the device
on until it is stopped.

```ts
    /** Publish the microphone on first use, then only mute and unmute it. */
    async setMicrophone(on) {
      if (!on) {
        await microphone?.mute();
      } else if (microphone) {
        await microphone.unmute();
      } else {
        const track = await createLocalAudioTrack();

        // The permission prompt may be answered after we left: release the device.
        if (closed) return track.stop();

        microphone = track;
        await room.localParticipant.publishTrack(track);
        if (closed) track.stop();
      }
    },

    /** Turning the camera off releases the device, so its light goes out. */
    async setCamera(on) {
      if (!on) {
        if (camera) await room.localParticipant.unpublishTrack(camera, true);
        camera = undefined;
      } else if (!camera) {
        const track = await createLocalVideoTrack();

        if (closed) return track.stop();

        camera = track;
        await room.localParticipant.publishTrack(track);
        if (closed) track.stop();
      }
    },
```

The permission prompt can be answered after you already left. `closed` makes
sure such a late track is stopped at once. Muting keeps the microphone track but
sends silence; turning the camera off releases the camera.

## Cleanup

```ts
  /** Stop all media first, then tell the server if asked to. */
  private async drop(change: Partial<CallState>, tellServer: boolean, closing = false): Promise<void> {
    const room = this.room;
    const callId = this.joinedId;
    this.attempt++;
    this.room = undefined;
    this.joinedId = undefined;
    this.set({ ...notJoined, phase: 'idle', busy: false, ...change });
    const disconnected = room?.disconnect().catch(() => {});
    // A closing page may not wait, so the leave request is sent immediately.
    if (tellServer && callId) await this.api.leave(callId, closing).catch(() => {});
    await disconnected;
  }
```

This runs on leave, call ended, lost access and `dispose` (group switch, sign-out,
closing the screen). On page close the browser may not finish the request; the
[sweeper](05-sweeper-and-ending.md) is the backup. After sign-out the leave
request is refused, so the sweeper marks you left about 30 s later.

## Permissions and errors

| Situation | What the user sees |
| --- | --- |
| microphone or camera blocked | a note; still in the call, can listen |
| sound blocked by autoplay | "Turn on sound" |
| call full, calls disabled, ended | a message; Start or Join stays available where it makes sense |
| service unavailable | message and "Try again" |
| connection lost | "Reconnecting", then Join again with a new token |

A polite `aria-live` region tells screen-reader users about incoming and ended
calls without interrupting them.

## Run and check

After restarting the local stack (`pnpm local:up`), open the member app in two
browser profiles, open the same circle (three members or more), start a call in
one and join in the other. The automated version is `tests/calls-web.test.ts`
(`CALLS_WEB_TEST=1`), which passed locally on 23 Dec 2026 with fake devices.

## Exercise

Add a "Mute on join" checkbox. Which file decides it, and which only shows it?

## "Unanswered" or "ended"?

The person who answers may still hold the old `ringing` copy of the call. So the
controller also remembers `met`: whether anyone else was ever in the room. Only a
ringing call where nobody met anyone is reported as unanswered; otherwise the message
is "The call ended."

Previous: [Tests and interview](07-tests-limits-interview.md) · [Index](README.md) · Next: [Ringing and decline](09-ringing-and-decline.md)
