import { createContext } from 'react';

/** A call accepted on the ringing banner, which its circle must join. */
export type Answering = { groupId: string; callId: string; audioOnly?: boolean };

/** Carries the accepted call from the banner to the circle's call panel. */
export const AnsweringCall = createContext<{
  call?: Answering;
  joined(): void;
  joinStarted?(groupId: string, callId: string): void;
  inCall?: boolean;
  setInCall?(value: boolean): void;
}>({
  joined: () => {},
});
