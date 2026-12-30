import { requireOptionalNativeModule } from 'expo';

/** What the member pressed, and the moment until which that call rings. */
export type CallChoice = { answer: boolean; ringsUntil: number };

type CallPage = {
  takeChoice(): CallChoice | null;
  stop(): void;
  addListener(event: 'choice', listener: () => void): { remove(): void };
};

/** The Android call page that can cover a locked phone (modules/incoming-call). iPhones do not have it. */
const page = requireOptionalNativeModule<CallPage>('IncomingCall');

/** Report what the member pressed on the call page, also when that press started the app. */
export function onCallChoice(listener: (choice: CallChoice) => void): () => void {
  const take = () => {
    const choice = page?.takeChoice();
    if (choice) listener(choice);
  };
  const subscription = page?.addListener('choice', take);
  take();

  return () => subscription?.remove();
}

/**
 * Is this the call the member pressed a button for? A choice must never answer another call,
 * because that would open the microphone. The push and the call can differ by a few milliseconds.
 */
export function choiceIsFor(choice: CallChoice, call: { ringsUntil: string }): boolean {
  return Math.abs(Date.parse(call.ringsUntil) - choice.ringsUntil) < 1000;
}

/** End the page, its vibration and its notice. */
export function stopCallPage(): void {
  page?.stop();
}
