import { memberName, type NamedMember } from '../member-ui/names';
import { CallError, isRinging, type Call } from './model';

/** A circle the member belongs to. */
export interface Circle {
  id: string;
  name: string;
  status: string;
}

/** A call that should ring, with its circle. */
export interface RingingCall {
  circle: Circle;
  call: Call;
  /** Missing until the circle's member list has been read. */
  caller?: string;
}

/** The live-update connection as the ringer sees it. */
export interface RingFeed {
  subscribe(groupId: string): void;
  unsubscribe(groupId: string): void;
  connect(): void;
  close(): void;
}

/** What the ringer needs from the app. */
export interface RingerOptions {
  selfId: string;
  circles(signal: AbortSignal): Promise<Circle[]>;
  active(groupId: string, signal: AbortSignal): Promise<Call | undefined>;
  members(groupId: string, signal: AbortSignal): Promise<NamedMember[]>;
  /** Open one connection; "changed" asks for a circle's call, "denied" means it was refused. */
  feed(events: { changed(groupId: string, signal: AbortSignal): Promise<void>; denied(): void }): RingFeed;
  /** Receives the calls that should ring now, and whether this person is already in a call. */
  update(ringing: RingingCall[], inCall: boolean): void;
}

// The live-update service accepts at most this many circles on one connection.
const MAX_CIRCLES = 32;
const RECHECK_MS = 30_000;

/** The ringers running in this app; there is one while a member is signed in. */
const running = new Set<Ringer>();

/** Look for new circles now, so a call in a circle that just became active rings at once. */
export function circlesChanged(): void {
  for (const ringer of running) void ringer.check();
}

/** A push tap may arrive after a missed live update; reread authenticated call state. */
export function refreshRingingCalls(): void {
  for (const ringer of running) void ringer.refresh();
}

/** Watch every circle of one member and report the calls that should ring. */
export class Ringer {
  private circles = new Map<string, Circle>();
  private readonly calls = new Map<string, Call>();
  /** The caller's name for each call that rang. */
  private readonly callers = new Map<string, string>();
  private readonly unread = new Set<string>();
  private readonly handled = new Set<string>();
  private readonly reads = new Map<string, number>();
  private readonly stop = new AbortController();
  private feed?: RingFeed;
  private checking = false;
  private checkAgain = false;
  private recheck?: ReturnType<typeof setInterval>;
  private silence?: ReturnType<typeof setTimeout>;

  /** Receive the server calls and the screen's update function. */
  constructor(private readonly options: RingerOptions) {}

  /** Begin watching, and look for new circles from time to time. */
  start(): void {
    running.add(this);
    void this.check();

    this.recheck = setInterval(() => {
      void this.check();
    }, RECHECK_MS);
  }

  /** Mark known calls unread before checking membership and authenticated call state again. */
  async refresh(): Promise<void> {
    for (const id of this.circles.keys()) this.unread.add(id);
    await this.check();
  }

  /** Compare the circle list with what we watch, and repeat reads that failed. */
  async check(): Promise<void> {
    if (this.stop.signal.aborted) return;

    // The list being read now may be older than the change, so read it once more afterwards.
    if (this.checking) {
      this.checkAgain = true;
      return;
    }

    this.checking = true;

    try {
      const circles = (await this.options.circles(this.stop.signal))
        .filter(circle => circle.status === 'active')
        .slice(0, MAX_CIRCLES);

      if (this.stop.signal.aborted) return;

      const next = new Map(circles.map(circle => [circle.id, circle]));
      const previous = this.circles;

      this.circles = next;

      // Free the places first, so the limit is never passed.
      for (const id of previous.keys()) {
        if (next.has(id)) continue;
        this.feed?.unsubscribe(id);
        this.calls.delete(id);
        this.unread.delete(id);
      }

      if (next.size && !this.feed) this.connect();
      else for (const id of next.keys()) if (!previous.has(id)) this.feed?.subscribe(id);

      this.publish();
      await Promise.all([...this.unread].map(id => this.read(id, this.stop.signal)));
    } catch {
      // The next check tries again.
    } finally {
      this.checking = false;
    }

    if (this.checkAgain) {
      this.checkAgain = false;
      await this.check();
    }
  }

  /** Open one connection that follows all circles. */
  private connect(): void {
    const feed = this.options.feed({
      changed: (groupId, signal) => this.read(groupId, signal),
      denied: () => {
        // One lost circle closes the whole connection; the next check opens a new one.
        if (this.feed === feed) this.feed = undefined;
      },
    });

    this.feed = feed;
    for (const id of this.circles.keys()) feed.subscribe(id);
    feed.connect();
  }

  /** Read one circle's call. A failure is remembered, never thrown, so the connection stays up. */
  private async read(groupId: string, signal: AbortSignal): Promise<void> {
    const read = (this.reads.get(groupId) ?? 0) + 1;
    this.reads.set(groupId, read);
    let call: Call | undefined;

    try {
      call = await this.options.active(groupId, signal);
    } catch (error) {
      const refused = error instanceof CallError && [403, 404].includes(error.status);

      if (!refused) {
        this.unread.add(groupId);
        return;
      }
    }

    // An older answer must not overwrite a newer one.
    if (signal.aborted || read !== this.reads.get(groupId) || !this.circles.has(groupId)) return;

    this.unread.delete(groupId);

    if (call) this.calls.set(groupId, call);
    else {
      this.calls.delete(groupId);
    }

    // Ring first; the name may follow a moment later.
    this.publish();
    if (call && isRinging(call, this.options.selfId)) void this.nameCaller(groupId, call);
  }

  /** Look up who is calling. Without a name the call rings all the same. */
  private async nameCaller(groupId: string, call: Call): Promise<void> {
    if (this.callers.has(call.id)) return;

    try {
      const members = await this.options.members(groupId, this.stop.signal);

      if (!members.some(member => member.userId === call.startedBy)) return;
      this.callers.set(call.id, memberName(members, call.startedBy));
      this.publish();
    } catch {
      // The screen keeps its general text.
    }
  }

  /** Stop ringing for a call that was answered or declined on this screen. */
  handle(callId: string): void {
    this.handled.add(callId);
    this.publish();
  }

  /** Tell the screen what rings now, and wake up when the next ring time ends. */
  private publish(): void {
    clearTimeout(this.silence);
    if (this.stop.signal.aborted) return;

    const ringing = [...this.calls]
      .filter(([, call]) => !this.handled.has(call.id) && isRinging(call, this.options.selfId))
      .map(([groupId, call]) => ({
        circle: this.circles.get(groupId)!,
        call,
        caller: this.callers.get(call.id),
      }));

    this.options.update(
      ringing,
      [...this.calls.values()].some(call => call.response === 'joined'),
    );

    if (ringing.length) {
      const next = Math.min(...ringing.map(({ call }) => Date.parse(call.ringsUntil)));
      this.silence = setTimeout(() => this.publish(), Math.max(0, next - Date.now()) + 50);
    }
  }

  /** Release the connection and the timers. */
  close(): void {
    running.delete(this);
    this.stop.abort();
    clearInterval(this.recheck);
    clearTimeout(this.silence);
    this.feed?.close();
  }
}
