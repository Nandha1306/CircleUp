import React, { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { createNativeClient } from '../../../../packages/realtime-client/native';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import type { Group } from '../auth/api';
import type { LoginController } from '../auth/controller';
import { GroupPolls } from '../GroupPolls';
import { controllerMemberSession } from './member-session';
import { StateView } from './phoneUi';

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
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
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
    }).catch(() => { if (mounted) setFailed(true); });
    return () => { mounted = false; listener.remove(); feed?.close(); };
  }, [controller, group.id, origin, attempt]);
  if (denied) return <StateView state="removed" text={`You left ${group.name} or the owner removed you.`} />;
  if (failed) return <StateView state="error" title="We couldn’t load the polls" onAction={() => {
    setFailed(false);
    setAttempt(value => value + 1);
  }} />;
  if (!session) return <StateView state="loading" title="Loading polls" />;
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
