export type CallMode = 'audio' | 'video';

export interface Call {
  id: string;
  mode: CallMode;
  status: 'ringing' | 'active' | 'ended';
  expiresAt: string;
}

export interface Grant {
  signalingUrl: string;
  token: string;
  expiresAt: string;
}

/** A refused or failed Calls request, carrying the server's status and code. */
export class CallError extends Error {
  /** Keep the status and code so the screen can choose a message. */
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export interface CallApi {
  active(signal?: AbortSignal): Promise<Call | undefined>;
  start(mode: CallMode): Promise<Call>;
  join(callId: string): Promise<Grant>;
  leave(callId: string, closing?: boolean): Promise<void>;
  end(callId: string): Promise<void>;
}

/** Something that can show a camera picture inside a platform view. */
export interface VideoHandle {
  attach(element: unknown): void;
  detach(element: unknown): void;
}

export interface Participant {
  id: string;
  self: boolean;
  speaking: boolean;
  micOn: boolean;
  video?: VideoHandle;
}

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

export type RoomFactory = (events: RoomEvents) => Promise<CallRoom>;
