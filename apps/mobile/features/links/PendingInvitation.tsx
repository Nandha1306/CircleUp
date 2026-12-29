import React, { useEffect, useState } from 'react';
import { Button, Text, View } from 'react-native';
import type { LoginController } from '../auth/controller';
import type { PendingInvitation as Invitation } from './InvitationLink';
import { circleJoinToken } from './invite-links';

/** Preview first. Opening a URL never calls the invitation response endpoint. */
export function PendingInvitation({
  invitation,
  controller,
  baseUrl,
  handled,
}: {
  invitation: Invitation;
  controller: LoginController;
  baseUrl: string;
  handled(): void;
}) {
  const [group, setGroup] = useState('');
  const [message, say] = useState('Loading invitation…');
  const [busy, setBusy] = useState(true);
  const [completed, setCompleted] = useState(false);
  const epoch = controller.sessionEpoch;
  const circleToken = circleJoinToken(invitation.token);

  useEffect(() => {
    const abort = new AbortController();
    setGroup('');
    setBusy(true);
    setCompleted(false);
    say('Loading invitation…');

    void controller.accessToken().then(async token => {
      const path = circleToken
        ? '/groups/join-link/preview'
        : '/groups/invites/preview';
      const response = await fetch(
        baseUrl.replace(/\/$/, '') + path,
        {
          signal: abort.signal,
          headers: {
            Authorization: 'Bearer ' + token,
            'Invite-Token': circleToken ?? invitation.token,
          },
        },
      );

      if (!response.ok) throw new Error('Invitation unavailable');
      const result = await response.json() as { groupName: string };

      if (!abort.signal.aborted && controller.sessionEpoch === epoch) {
        setGroup(result.groupName);
        say(circleToken
          ? 'Review this circle before joining.'
          : 'Review this circle before accepting.');
      }
    })
      .catch(() => {
        if (!abort.signal.aborted) {
          say('Invitation unavailable. Check the link and invited account.');
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setBusy(false);
      });

    return () => abort.abort();
  }, [invitation, controller, baseUrl, epoch, circleToken]);

  async function respond(decision: 'accept' | 'decline') {
    setBusy(true);

    try {
      const token = await controller.accessToken();
      if (controller.sessionEpoch !== epoch) return;
      const path = circleToken
        ? '/groups/join-link/join'
        : '/groups/invites/response';
      const response = await fetch(
        baseUrl.replace(/\/$/, '') + path,
        {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            'Invite-Token': circleToken ?? invitation.token,
            ...(!circleToken ? {
              'Idempotency-Key': 'phone-link-' + invitation.request + '-' + decision,
            } : {}),
          },
          ...(!circleToken ? { body: JSON.stringify({ decision }) } : {}),
        },
      );

      if (!response.ok) throw new Error('Invitation unavailable');
      const result = circleToken
        ? await response.json() as { status: string }
        : undefined;

      if (controller.sessionEpoch !== epoch) return;

      if (!circleToken || result?.status === 'joined') {
        handled();
        await controller.loadGroups();
      } else {
        setCompleted(true);
        say(
          result?.status === 'waiting_for_parent'
            ? 'Your parent must approve this circle before you join.'
            : 'The circle owner must approve before you join.',
        );
      }
    } catch {
      say('Could not respond. Check the invited account or try again.');
    } finally {
      setBusy(false);
    }
  }

  return <View>
    <Text accessibilityRole="header">{group ? 'Invitation to ' + group : 'Invitation'}</Text>
    <Text accessibilityLiveRegion="polite">{message}</Text>

    {group && !completed && (
      circleToken
        ? <Button title="Join circle" disabled={busy} onPress={() => void respond('accept')} />
        : <>
          <Button title="Accept invitation" disabled={busy} onPress={() => void respond('accept')} />
          <Button title="Decline invitation" disabled={busy} onPress={() => void respond('decline')} />
        </>
    )}

    <Button title="Dismiss invitation" disabled={busy} onPress={handled} />
  </View>;
}
