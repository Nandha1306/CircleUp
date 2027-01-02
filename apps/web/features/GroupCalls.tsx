import React, { useMemo } from 'react';
import { createCallApi } from '../../../packages/calls-ui/api';
import { Calls, type CallMember } from '../../../packages/calls-ui/Calls';
import { createWebRoom } from '../../../packages/calls-ui/web-room';
import { useCallRinging } from './CallRinging';
import type { MemberSessionAccess } from '../../../packages/member-ui/session';

/** Connect the shared call screen to this web app's session and service address. */
export function GroupCalls({
  groupId,
  members,
  version,
  session,
  activityChanged,
}: {
  groupId: string;
  members: CallMember[];
  version: number;
  session: MemberSessionAccess;
  activityChanged?: (active: boolean) => void;
}) {
  const calls = useCallRinging();

  const api = useMemo(
    () => createCallApi({ origin: import.meta.env.VITE_CALLS_ORIGIN ?? '', groupId, session }),
    [groupId, session],
  );

  return (
    <Calls
      api={api}
      createRoom={createWebRoom}
      members={members}
      selfId={session.identity?.userId ?? ''}
      version={version}
      answering={calls?.answering?.groupId === groupId ? calls.answering.callId : undefined}
      answeringAudioOnly={calls?.answering?.audioOnly}
      answered={calls?.answered}
      handled={calls?.handled}
      activityChanged={activityChanged}
    />
  );
}
