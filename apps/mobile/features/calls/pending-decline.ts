import { CallError } from '../../../../packages/calls-ui/model';
import type { RingingCall } from '../../../../packages/calls-ui/ringer';
import { readMemberIdentity, type MemberSessionAccess } from '../../../../packages/member-ui/session';

/** A restored/refreshed token must still belong to the login that received the action. */
export function declineSession(
  session: MemberSessionAccess,
  current: () => boolean,
): MemberSessionAccess {
  const identity = session.identity;
  return {
    identity,
    async access(signal) {
      if (!identity || !current()) throw new CallError(401, 'INVALID_SESSION');
      const token = await session.access(signal);
      const renewed = readMemberIdentity(token);
      if (!current() || renewed.expiresAt <= Date.now() ||
        renewed.userId !== identity.userId || renewed.sessionId !== identity.sessionId) {
        throw new CallError(401, 'INVALID_SESSION');
      }
      return token;
    },
  };
}

type Pending = {
  call: RingingCall;
  until: number;
  timer?: ReturnType<typeof setTimeout>;
};

/** Keep one authenticated decline per call through a short outage, never past its ring deadline. */
export class PendingDeclines {
  private readonly calls = new Map<string, Pending>();
  private stopped = false;

  constructor(private readonly options: {
    current(): boolean;
    send(call: RingingCall): Promise<void>;
    quiet(callId: string): void;
  }) {}

  add(call: RingingCall): void {
    const until = Date.parse(call.call.ringsUntil);
    if (this.stopped || !this.options.current() || !Number.isFinite(until) || until <= Date.now()) return;
    const key = call.circle.id + '/' + call.call.id;
    if (this.calls.has(key)) return;
    const pending = { call, until };
    this.calls.set(key, pending);
    this.options.quiet(call.call.id);
    void this.send(pending);
  }

  private async send(pending: Pending): Promise<void> {
    if (this.stopped || !this.options.current() || Date.now() >= pending.until) return;
    try {
      await this.options.send(pending.call);
    } catch (error) {
      // Authorization/relationship refusals are final. Only temporary failures may be retried.
      const status = error instanceof CallError ? error.status : 503;
      if (status !== 0 && status !== 408 && status !== 429 && status < 500) return;
      if (this.stopped || !this.options.current() || Date.now() + 1000 >= pending.until) return;
      pending.timer = setTimeout(() => { void this.send(pending); }, 1000);
    }
    // Retain the entry until this login ends, so a second native/UI tap cannot send it again.
  }

  close(): void {
    this.stopped = true;
    for (const pending of this.calls.values()) clearTimeout(pending.timer);
    this.calls.clear();
  }
}
