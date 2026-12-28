import React, { useEffect, useState } from 'react';
import { Button, Text, View } from 'react-native';
import type { LoginController } from '../auth/controller';
import type { PendingInvitation as Invitation } from './InvitationLink';

/** Preview first. Opening a URL never calls the invitation response endpoint. */
export function PendingInvitation({ invitation, controller, baseUrl, handled }: {
  invitation: Invitation;
  controller: LoginController;
  baseUrl: string;
  handled(): void;
}) {
  const [group, setGroup] = useState('');
  const [message, say] = useState('Loading invitation…');
  const [busy, setBusy] = useState(true);
  const epoch = controller.sessionEpoch;
  useEffect(() => {
    const abort = new AbortController();
    setGroup(''); setBusy(true); say('Loading invitation…');
    void controller.accessToken().then(async token => {
      const response = await fetch(baseUrl.replace(/\/$/, '') + '/groups/invites/preview', {
        signal: abort.signal,
        headers: { Authorization: 'Bearer ' + token, 'Invite-Token': invitation.token },
      });
      if (!response.ok) throw new Error('Invitation unavailable');
      const result = await response.json() as { groupName: string };
      if (!abort.signal.aborted && controller.sessionEpoch === epoch) {
        setGroup(result.groupName); say('Review this circle before accepting.');
      }
    }).catch(() => { if (!abort.signal.aborted) say('Invitation unavailable. Check the link and invited account.'); })
      .finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [invitation, controller, baseUrl, epoch]);

  async function respond(decision: 'accept' | 'decline') {
    setBusy(true);
    try {
      const token = await controller.accessToken();
      if (controller.sessionEpoch !== epoch) return;
      const response = await fetch(baseUrl.replace(/\/$/, '') + '/groups/invites/response', {
        method: 'POST', headers: {
          Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
          'Invite-Token': invitation.token, 'Idempotency-Key': 'phone-link-' + invitation.request + '-' + decision,
        }, body: JSON.stringify({ decision }),
      });
      if (!response.ok) throw new Error('Invitation unavailable');
      if (controller.sessionEpoch === epoch) { handled(); await controller.loadGroups(); }
    } catch { say('Could not respond. Check the invited account or try again.'); }
    finally { setBusy(false); }
  }

  return <View>
    <Text accessibilityRole="header">{group ? 'Invitation to ' + group : 'Invitation'}</Text>
    <Text accessibilityLiveRegion="polite">{message}</Text>
    {group && <><Button title="Accept invitation" disabled={busy} onPress={() => void respond('accept')} />
      <Button title="Decline invitation" disabled={busy} onPress={() => void respond('decline')} /></>}
    <Button title="Dismiss invitation" disabled={busy} onPress={handled} />
  </View>;
}
