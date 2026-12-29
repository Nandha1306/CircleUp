import React from 'react';
import { Text } from 'react-native';
import { GroupEvents } from '../GroupEvents';
import { useCircleFeed, type CircleTab } from './useCircleFeed';

/** Events tab of one circle with its own live feed. */
export function ConnectedEvents(tab: CircleTab) {
  const { session, members, denied, version } = useCircleFeed(tab);

  if (denied) return <Text accessibilityRole="alert">Circle access changed. Return to your circles.</Text>;
  if (!session) return <Text accessibilityLiveRegion="polite">Opening events…</Text>;

  return <GroupEvents
    groupName={tab.group.name}
    groupId={tab.group.id}
    session={session}
    origin={tab.origin}
    members={members}
    version={version}
  />;
}
