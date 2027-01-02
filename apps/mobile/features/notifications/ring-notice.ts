import * as Notifications from 'expo-notifications';
import { stopCallPage } from '../calls/incoming-call';
import { refreshRingingCalls } from '../../../../packages/calls-ui/ringer';

// The server gives the ringing notice and "Missed call" this same name.
const NAME = 'circleup-call';

/** Calls that ring until this moment have stopped ringing in the app. */
let quietUntil = 0;

/**
 * Decide what a notice does while the app is open. The ringing notice also makes the sound for the
 * call screen, so it is only refused when it arrives after the member has answered.
 */
Notifications.setNotificationHandler({
  handleNotification: async ({ request }) => {
    const data = request.content.data;
    const show = data?.kind !== 'call' || Number(data.expiresAt) > quietUntil;

    // The live connection may still be waking up, and the call screen makes the phone vibrate.
    if (show && data?.kind === 'call') refreshRingingCalls();

    return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: show };
  },
});

/** End the sound and the notice of a call that no longer rings, and refuse a late one. */
export async function stopRingNotice(ringsUntil: number): Promise<void> {
  quietUntil = Math.max(quietUntil, ringsUntil);
  stopCallPage();

  for (const { request } of await Notifications.getPresentedNotificationsAsync()) {
    // "Missed call" has the same name, and must stay until the member has seen it.
    if (request.identifier.includes(NAME) && request.content.title !== 'Missed call') {
      await Notifications.dismissNotificationAsync(request.identifier);
    }
  }
}
