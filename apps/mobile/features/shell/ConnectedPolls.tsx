import React, { useEffect, useState } from 'react';
import { AppState, Text } from 'react-native';
import { createNativeClient } from '../../../../packages/realtime-client/native';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import type { Group } from '../auth/api';
import type { LoginController } from '../auth/controller';
import { GroupPolls } from '../GroupPolls';
import { controllerMemberSession } from './member-session';

export function ConnectedPolls({
  controller,
  origin,
  group,
  initialPollId,
  initialPollRequest,
  readOnly,
}: {
  controller: LoginController;
  origin: string;
  group: Group;
  initialPollId?: string;
  initialPollRequest?: number;
  readOnly?: boolean;
}) {
  const [session, setSession] = useState<MemberSessionAccess>();
  const [denied, setDenied] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let mounted = true;
    let feed: ReturnType<typeof createNativeClient> | undefined;
    const revoke = () => { if (mounted) setDenied(true); };
    const refresh = () => { if (mounted) setVersion(value => value + 1); };
    const listener = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    void controllerMemberSession(controller).then(member => {
      if (!mounted || !member.identity) return;
      feed = createNativeClient({
        actorKey: member.identity.userId + '/' + member.identity.sessionId,
        apiOrigin: origin, socketUrl: origin.replace(/^https:/, 'wss:') + '/v1/realtime/socket',
        token: signal => member.access(signal), snapshot: async () => null, apply: refresh, clear: revoke,
      });
      feed.subscribe(group.id);
      feed.connect();
      setSession(member);
    }).catch(revoke);
    return () => { mounted = false; listener.remove(); feed?.close(); };
  }, [controller, group.id, origin]);
  if (denied) return <Text accessibilityRole="alert">Circle access changed. Return to your circles.</Text>;
  if (!session) return <Text accessibilityLiveRegion="polite">Opening polls…</Text>;
  return <GroupPolls
    groupName={group.name}
    groupId={group.id}
    session={session}
    origin={origin}
    version={version}
    initialPollId={initialPollId}
    initialPollRequest={initialPollRequest}
    readOnly={readOnly}
  />;
}
