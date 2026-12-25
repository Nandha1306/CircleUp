import React, { useEffect, useState } from 'react';
import { AppState, Text } from 'react-native';
import { createNativeClient } from '../../../../packages/realtime-client/native';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import type { Group } from '../auth/api';
import type { LoginController } from '../auth/controller';
import { GroupEvents } from '../GroupEvents';
import { controllerMemberSession } from './member-session';

type Props = { controller: LoginController; origin: string; group: Group };

// The standalone native tab has no Groups panel to own its revocation subscription.
/** Events tab with its own live feed, which also notices when access to the circle is lost. */
export function ConnectedEvents({ controller, origin, group }: Props) {
  const [session, setSession] = useState<MemberSessionAccess>();
  const [denied, setDenied] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let mounted = true;
    let feed: ReturnType<typeof createNativeClient> | undefined;

    // Losing access to the circle replaces the screen with a message.
    const revoke = () => {
      if (mounted) setDenied(true);
    };

    // A new version number makes the events screen re-read.
    const refresh = () => {
      if (mounted) setVersion(value => value + 1);
    };

    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') refresh();
    });

    void controllerMemberSession(controller)
      .then(member => {
        if (!mounted || !member.identity) return;

        feed = createNativeClient({
          actorKey: member.identity.userId + '/' + member.identity.sessionId,
          apiOrigin: origin,
          socketUrl: origin.replace(/^https:/, 'wss:') + '/v1/realtime/socket',
          token: signal => member.access(signal),
          // The Events hook validates access on each snapshot notification.
          snapshot: async () => null,
          apply: refresh,
          clear: revoke,
        });

        feed.subscribe(group.id);
        feed.connect();
        setSession(member);
      })
      .catch(revoke);

    return () => {
      mounted = false;
      listener.remove();
      feed?.close();
    };
  }, [controller, group.id, origin]);

  if (denied) return <Text accessibilityRole="alert">Circle access changed. Return to your circles.</Text>;
  if (!session) return <Text accessibilityLiveRegion="polite">Opening events…</Text>;

  return <GroupEvents
    groupName={group.name}
    groupId={group.id}
    session={session}
    origin={origin}
    version={version}
  />;
}
