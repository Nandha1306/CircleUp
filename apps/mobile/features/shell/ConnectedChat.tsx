import React from 'react';
import { GroupChat } from '../GroupChat';
import { StateView } from './phoneUi';
import { useCircleFeed, type CircleTab } from './useCircleFeed';

/** Chat tab of one circle with its own live feed. */
export function ConnectedChat(tab: CircleTab) {
  const { session, members, denied, version, chats } = useCircleFeed(tab);

  if (denied) return <StateView state="removed" text={`You left ${tab.group.name} or the owner removed you.`} />;
  if (!session) return <StateView state="loading" title="Loading messages" />;

  return <GroupChat
    groupName={tab.group.name}
    groupId={tab.group.id}
    session={session}
    origin={tab.origin}
    members={members}
    version={version + chats}
  />;
}
