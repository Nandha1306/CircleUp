export type HostSelection = 'realtime-member' | 'groups-demo' | 'gateway-app';

export function selectMobileHost(isDevelopment: boolean, realtimeMember: string | undefined,
  groupsDemo: string | undefined): HostSelection {
  if (isDevelopment && realtimeMember === '1') return 'realtime-member';
  if (isDevelopment && groupsDemo === '1') return 'groups-demo';
  return 'gateway-app';
}
