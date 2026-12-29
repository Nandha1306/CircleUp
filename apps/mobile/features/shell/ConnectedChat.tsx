import React from 'react';
import { Text } from 'react-native';
import { GroupChat } from '../GroupChat';
import { useCircleFeed, type CircleTab } from './useCircleFeed';

/** Chat tab of one circle with its own live feed. */
export function ConnectedChat(tab: CircleTab) {
  const { session, members, denied, version, chats } = useCircleFeed(tab);

  if (denied) return <Text accessibilityRole="alert">Circle access changed. Return to your circles.</Text>;
  if (!session) return <Text accessibilityLiveRegion="polite">Opening chat…</Text>;

  return <GroupChat
    groupName={tab.group.name}
    groupId={tab.group.id}
    session={session}
    origin={tab.origin}
    members={members}
    version={version + chats}
  />;
}
