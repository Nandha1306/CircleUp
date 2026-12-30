import {
  CallError,
  type Call,
  type CallApi,
  type CallMode,
  type CallRoom,
  type Participant,
  type RoomFactory,
} from './model';

/** What the call area is doing now. */
export type Phase = 'loading' | 'idle' | 'connecting' | 'in-call' | 'reconnecting';

/** Which message, if any, to show about the call. */
export type Notice =
  | ''
  | 'full'
  | 'disabled'
  | 'ended'
  | 'unanswered'
  | 'denied'
  | 'group_unavailable'
  | 'unavailable'
  | 'connect_failed'
  | 'disconnected'
  | 'end_denied'
  | 'busy'
  | 'member_gone'
  | 'cannot_call';

/** Everything the call screen draws. */
export interface CallState {
  phase: Phase;
  /** The group's live call, whether or not this user is in it. */
  call?: Call;
  participants: Participant[];
  micOn: boolean;
  cameraOn: boolean;
  micBlocked: boolean;
  cameraBlocked: boolean;
  audioBlocked: boolean;
  declined: boolean;
  busy: boolean;
  notice: Notice;
}

// Media state while not in a call.
const notJoined = {
  participants: [] as Participant[],
  micOn: false,
  cameraOn: false,
  micBlocked: false,
  cameraBlocked: false,
  audioBlocked: false,
};

/** Map a server refusal to the message the screen should show. */
function noticeOf(error: unknown): Notice {
  const code = error instanceof CallError ? error.code : '';
  const status = error instanceof CallError ? error.status : 0;

  if (code === 'CALL_FULL') return 'full';
  if (code === 'CALL_ENDED' || code === 'UNKNOWN_CALL') return 'ended';
  if (code === 'CALLS_DISABLED') return 'disabled';
  if (code === 'GROUP_UNAVAILABLE') return 'group_unavailable';
  if (code === 'CIRCLE_BUSY') return 'busy';
  if (code === 'UNKNOWN_MEMBER') return 'member_gone';
  if (code === 'CALL_UNAVAILABLE') return 'cannot_call';
  if (status === 401 || status === 403) return 'denied';

  return 'unavailable';
}

/**
 * The call logic for one group, with no React or browser code.
 * Room tokens live only in local variables and never enter the state.
 */
export class CallController {
  private state: CallState = { phase: 'loading', ...notJoined, declined: false, busy: false, notice: '' };
  private readonly listeners = new Set<() => void>();
  private room?: CallRoom;
  private joinedId?: string;
  private declinedId?: string;
  private attempt = 0;
  private reads = 0;
  private disposed = false;
  private readonly switching = new Set<string>();

  /** Receive the server calls and a factory for media rooms. */
  constructor(
    private readonly api: CallApi,
    private readonly createRoom: RoomFactory,
  ) {}

  /** Return the current state; the object changes identity on every update. */
  getState = (): CallState => this.state;

  /** Listen for state changes and return the matching unsubscribe function. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Merge a change into the state and tell the listeners. */
  private set(change: Partial<CallState>): void {
    if (this.disposed) return;

    const next = { ...this.state, ...change };

    next.declined =
      next.call !== undefined && (next.call.id === this.declinedId || next.call.response === 'declined');

    this.state = next;
    this.listeners.forEach(listener => listener());
  }

  /** Ask the server which call is live, and drop ours if it is gone. */
  async refresh(): Promise<void> {
    // While connecting, the join result is the newer truth.
    if (this.disposed || this.state.phase === 'connecting') return;

    const read = ++this.reads;
    const attempt = this.attempt;
    let call: Call | undefined;

    try {
      call = await this.api.active();
    } catch (error) {
      if (read !== this.reads || attempt !== this.attempt) return;

      const notice = noticeOf(error);

      // Losing permission ends our media; an outage does not, because media flows separately.
      if (notice === 'denied' || notice === 'group_unavailable') {
        await this.drop({ call: undefined, notice }, false);
      } else {
        this.set({ phase: this.state.phase === 'loading' ? 'idle' : this.state.phase, notice });
      }

      return;
    }

    // An older answer must not overwrite a newer one.
    if (read !== this.reads || attempt !== this.attempt) return;

    if (this.joinedId && call?.id !== this.joinedId) {
      await this.drop({ call, notice: this.endedNotice() }, false);
      return;
    }

    this.set({
      call,
      phase: this.state.phase === 'loading' ? 'idle' : this.state.phase,
      notice: this.state.notice === 'unavailable' ? '' : this.state.notice,
    });
  }

  /** Whether anyone else was in the room since this member joined. */
  private met = false;

  /** Choose the message for a call that is gone: nobody came, or it simply ended. */
  private endedNotice(): Notice {
    // Someone who answered can still hold the "ringing" copy, although the call did happen.
    return this.state.call?.status === 'ringing' && !this.met ? 'unanswered' : 'ended';
  }

  /** Join a call that was answered outside this screen, if it is still the live one. */
  async answer(callId: string, audioOnly = false): Promise<void> {
    if (this.disposed || this.state.busy || this.joinedId) return;

    const attempt = ++this.attempt;

    this.set({ busy: true, phase: 'connecting', notice: '' });
    let call: Call | undefined;
    let notice: Notice = 'ended';

    try {
      call = await this.api.active();
    } catch (error) {
      notice = noticeOf(error);
    }

    if (attempt !== this.attempt || this.disposed) return;

    if (call?.id !== callId) {
      this.set({ busy: false, phase: 'idle', call, notice });
      return;
    }

    this.set({ call, busy: false });
    await this.join(audioOnly);
  }

  /** Start a call and join it; auto-join an existing call only when both are group calls. */
  async start(mode: CallMode, calleeId?: string): Promise<void> {
    if (this.disposed || this.state.busy || this.joinedId) return;

    const attempt = ++this.attempt;

    this.set({ busy: true, phase: 'connecting', notice: '' });
    let call: Call | undefined;
    let alreadyActive = false;

    try {
      call = await this.api.start(mode, calleeId);
    } catch (error) {
      if (!(error instanceof CallError) || error.code !== 'CALL_ALREADY_ACTIVE') {
        if (attempt === this.attempt) this.set({ busy: false, phase: 'idle', notice: noticeOf(error) });
        return;
      }

      alreadyActive = true;
      call = await this.api.active().catch(() => undefined);
    }

    if (attempt !== this.attempt || this.disposed) return;

    if (!call) {
      this.set({ busy: false, phase: 'idle', notice: 'unavailable' });
      return;
    }

    // Never open the microphone into a different kind of call than the user asked for.
    if (alreadyActive && (calleeId !== undefined || call.calleeId !== undefined)) {
      this.set({ busy: false, phase: 'idle', call, notice: 'busy' });
      return;
    }

    this.set({ call, busy: false });
    await this.join();
  }

  /** Get a new grant, connect, and then turn on the microphone and camera. */
  async join(audioOnly = false): Promise<void> {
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
        changed: () => {
          if (!stale()) this.sync();
        },
        reconnecting: () => {
          if (!stale()) this.set({ phase: 'reconnecting' });
        },
        reconnected: () => {
          if (!stale()) this.set({ phase: 'in-call' });
        },
        // A failed connect also reports this; the catch below handles that case.
        disconnected: () => {
          if (!stale() && this.joinedId) void this.lost();
        },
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
    this.declinedId = undefined;
    this.set({ busy: false, phase: 'in-call' });
    this.sync();
    // Our copy is from before we answered, and would keep saying that the call is ringing.
    if (this.met) void this.refresh();
    // A refused microphone or camera still leaves the user able to listen.
    await this.media('microphone', true);
    if (call.mode === 'video' && !audioOnly && !stale()) await this.media('camera', true);
  }

  /** Undo a join that finished after the user had already moved on. */
  private async abandon(callId: string, room?: CallRoom): Promise<void> {
    await room?.disconnect().catch(() => {});
    await this.api.leave(callId).catch(() => {});
  }

  /** Copy the room's participants into the state. */
  private sync(): void {
    if (!this.room) return;

    this.met ||= this.room.participants().length > 1;
    this.set({ participants: this.room.participants(), audioBlocked: !this.room.canPlayAudio() });
  }

  /** Turn the microphone or camera on or off and remember a refusal. */
  private async media(device: 'microphone' | 'camera', on: boolean): Promise<void> {
    const room = this.room;
    // A second press while a device is still opening would create a track nobody stops.
    if (!room || this.switching.has(device)) return;

    this.switching.add(device);

    try {
      await (device === 'microphone' ? room.setMicrophone(on) : room.setCamera(on));
      if (room !== this.room) return;

      this.set(
        device === 'microphone' ? { micOn: on, micBlocked: false } : { cameraOn: on, cameraBlocked: false },
      );
    } catch {
      if (room !== this.room) return;

      this.set(
        device === 'microphone'
          ? { micOn: false, micBlocked: true }
          : { cameraOn: false, cameraBlocked: true },
      );
    } finally {
      this.switching.delete(device);
    }

    this.sync();
  }

  /** Mute or unmute; after a refusal this asks for permission again. */
  toggleMicrophone = () => this.media('microphone', !this.state.micOn);

  /** Switch the camera off or on. */
  toggleCamera = () => this.media('camera', !this.state.cameraOn);

  /** Start audio playback after the browser blocked it; must follow a click. */
  async turnOnSound(): Promise<void> {
    await this.room?.startAudio().catch(() => {});
    this.sync();
  }

  /** Say no to the incoming call; it goes quiet here even if the server cannot be reached. */
  async decline(): Promise<void> {
    const call = this.state.call;
    if (!call || this.joinedId || this.state.busy) return;

    this.declinedId = call.id;
    this.set({});

    try {
      await this.api.decline(call.id);
    } catch (error) {
      if (this.state.call?.id === call.id) this.set({ notice: noticeOf(error) });
    }
  }

  /** Stop all media first, then tell the server if asked to. */
  private async drop(change: Partial<CallState>, tellServer: boolean, closing = false): Promise<void> {
    const room = this.room;
    const callId = this.joinedId;

    this.attempt++;
    this.room = undefined;
    this.joinedId = undefined;
    this.met = false;
    this.set({ ...notJoined, phase: 'idle', busy: false, ...change });
    const disconnected = room?.disconnect().catch(() => {});

    // A closing page may not wait, so the leave request is sent immediately.
    if (tellServer && callId) await this.api.leave(callId, closing).catch(() => {});
    await disconnected;
  }

  /** The server or network closed the room: find out whether the call still exists. */
  private async lost(): Promise<void> {
    const gone = this.endedNotice();
    await this.drop({ notice: 'disconnected' }, false);
    const attempt = this.attempt;
    const call = await this.api.active().catch(() => this.state.call);

    // The user may already have joined again while we were asking.
    if (attempt !== this.attempt) return;

    this.set({ call, notice: call ? 'disconnected' : gone });
  }

  /** Leave the call; it may go on for the others. */
  async leave(closing = false): Promise<void> {
    await this.drop({ notice: '' }, true, closing);
    if (!closing) await this.refresh();
  }

  /** End the call for everyone, if the server allows it. */
  async end(): Promise<void> {
    const callId = this.joinedId;
    if (!callId || this.state.busy) return;

    this.set({ busy: true, notice: '' });

    try {
      await this.api.end(callId);
    } catch (error) {
      const refused = error instanceof CallError && error.code === 'END_DENIED';
      this.set({ busy: false, notice: refused ? 'end_denied' : noticeOf(error) });
      return;
    }

    await this.drop({ call: undefined, notice: 'ended' }, false);
  }

  /** Release everything when the screen goes away or the group changes. */
  dispose(): void {
    if (this.disposed) return;

    void this.drop({}, true);
    this.disposed = true;
    this.listeners.clear();
  }
}
