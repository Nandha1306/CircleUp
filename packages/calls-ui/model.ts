export type CallMode = 'audio' | 'video';

/** A call as the Calls service returns it. */
export interface Call {
  id: string;
  mode: CallMode;
  status: 'ringing' | 'active' | 'ended';
  expiresAt: string;
  startedBy: string;
  ringsUntil: string;
  /** This member's own answer. */
  response: 'none' | 'joined' | 'left' | 'declined';
  declinedCount: number;
  /** Present only for a one-to-one call: the member who was called. */
  calleeId?: string;
}

/** True while this member should be rung: not their call, not answered, and still in time. */
export function isRinging(call: Call, selfId: string, now = Date.now()): boolean {
  return call.status !== 'ended' &&
    call.startedBy !== selfId &&
    call.response === 'none' &&
    now < Date.parse(call.ringsUntil);
}

/** Where to connect and the short-lived room token. */
export interface Grant {
  signalingUrl: string;
  token: string;
  expiresAt: string;
}

/** A refused or failed Calls request, carrying the server's status and code. */
export class CallError extends Error {
  /** Keep the status and code so the screen can choose a message. */
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

/** The Calls server requests the screens make. */
export interface CallApi {
  active(signal?: AbortSignal): Promise<Call | undefined>;
  start(mode: CallMode, calleeId?: string): Promise<Call>;
  join(callId: string): Promise<Grant>;
  decline(callId: string): Promise<void>;
  leave(callId: string, closing?: boolean): Promise<void>;
  end(callId: string): Promise<void>;
}

/** Something that can show a camera picture inside a platform view. */
export interface VideoHandle {
  attach(element: unknown): void;
  detach(element: unknown): void;
}

/** One person in the media room. */
export interface Participant {
  id: string;
  self: boolean;
  speaking: boolean;
  micOn: boolean;
  video?: VideoHandle;
}

/** What a room reports back to the controller. */
export interface RoomEvents {
  changed(): void;
  reconnecting(): void;
  reconnected(): void;
  disconnected(): void;
}

/** The media room as the controller sees it; web and mobile supply their own. */
export interface CallRoom {
  connect(url: string, token: string): Promise<void>;
  setMicrophone(on: boolean): Promise<void>;
  setCamera(on: boolean): Promise<void>;
  participants(): Participant[];
  canPlayAudio(): boolean;
  startAudio(): Promise<void>;
  disconnect(): Promise<void>;
}

/** Creates a platform room that sends its events to the controller. */
export type RoomFactory = (events: RoomEvents) => Promise<CallRoom>;
