import type { Notice } from './controller';

/** The sentence shown for each call notice, shared by web and phone. */
export const messages: Record<Exclude<Notice, ''>, string> = {
  full: 'This call is full. Try again when someone leaves.',
  disabled: 'Calls are turned off for this group.',
  ended: 'The call ended.',
  unanswered: 'No one joined the call.',
  denied: 'You no longer have access to this call.',
  group_unavailable: 'Calls open when this circle has enough members.',
  unavailable: 'Calls are unavailable right now.',
  connect_failed: 'Could not connect to the call. Check your network and join again.',
  disconnected: 'You were disconnected. Join again to continue.',
  end_denied: 'Only the person who started the call or the circle owner can end it for everyone.',
  busy: 'Another call is already running in this circle. Try again when it ends.',
  member_gone: 'This person is no longer in the circle.',
  cannot_call: 'You cannot call this person one-to-one.',
};
