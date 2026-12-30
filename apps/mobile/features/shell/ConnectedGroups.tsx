import React, { useEffect, useMemo, useState } from 'react';
import { Text } from 'react-native';
import { GroupChat } from '../GroupChat';
import { GroupEvents } from '../GroupEvents';
import { GroupPolls } from '../GroupPolls';
import { circlesChanged } from '../../../../packages/calls-ui/ringer';
import { Groups } from '../../../../packages/groups-ui/Groups';
import { Family } from '../../../../packages/groups-ui/Family';
import { Classes } from '../../../../packages/groups-ui/Classes';
import { TeacherSplit } from '../../../../packages/expenses-ui/TeacherSplit';
import type { MemberSessionAccess } from '../../../../packages/member-ui/session';
import type { LoginController } from '../auth/controller';
import { memberControls } from '../../MemberControls';
import { Park } from '../../Park';
import { openUrl } from '../../openUrl';
import { controllerMemberSession } from './member-session';
import { GroupExpenses } from './GroupExpenses';
import { GroupCalls } from '../calls/GroupCalls';
import { ParentLinking } from '../../../../packages/member-ui/guardians';
import { controllerGuardianApi } from '../auth/parent-links';
import { ExportMyData } from './ExportMyData';
import { DeleteMyAccount } from './DeleteMyAccount';
import { PhoneCircle, PhoneCircleLayout } from './PhoneCircleLayout';
import { MobileProfile } from '../auth/MobileProfile';

/** The circles area for a signed-in member, with parent links and the family list below it. */
export function ConnectedGroups({
  controller,
  baseUrl,
  openGroup,
  photos,
  location,
}: {
  controller: LoginController;
  baseUrl: string;
  /** Open this circle first, for example when a call from it was answered. */
  openGroup?: string;
  photos?: React.ContextType<typeof PhoneCircle>['photos'];
  location?: React.ContextType<typeof PhoneCircle>['location'];
}) {
  const [session, setSession] = useState<MemberSessionAccess>();
  const [failed, setFailed] = useState(false);
  const guardianEpoch = controller.sessionEpoch;

  const guardianApi = useMemo(
    () => controllerGuardianApi(controller, baseUrl),
    [controller, baseUrl, guardianEpoch],
  );

  useEffect(() => {
    let active = true;

    void controllerMemberSession(controller)
      .then(session => {
        if (active) setSession(session);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
    };
  }, [controller]);

  if (failed) return <Text accessibilityRole="alert">Your session is unavailable. Sign in again.</Text>;
  if (!session) return <Text accessibilityLiveRegion="polite">Opening your circles…</Text>;

  const origin = baseUrl.replace(/\/v1$/, '');

  // Account and family tools sit under the circles home, not under every circle.
  const footer = <>
    <MobileProfile key={'profile/' + guardianEpoch} controller={controller} baseUrl={baseUrl} />
    <ParentLinking key={guardianEpoch} {...memberControls} api={guardianApi} waiting={false} />
    <ExportMyData
      sessionKey={guardianEpoch}
      access={signal => session.access(signal)}
      current={() => controller.sessionEpoch === guardianEpoch}
      origins={{
        identity: origin,
        groups: origin,
        location: origin,
        media: origin,
        notifications: origin,
        expenses: origin,
        calls: origin,
        events: origin,
      }}
    />
    <DeleteMyAccount
      sessionKey={guardianEpoch}
      identityOrigin={origin}
      groupsOrigin={origin}
      session={session}
      signedOut={notice => controller.endForDeletion(notice)}
      current={() => controller.sessionEpoch === guardianEpoch}
    />
    <Family
      embedded
      Button={memberControls.Button}
      Line={memberControls.Line}
      session={session}
      origin={origin}
      notificationsOrigin={process.env.EXPO_PUBLIC_NOTIFICATIONS_ORIGIN ?? origin}
      expensesOrigin={process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? origin}
    />
    <Classes
      renderSplit={groupId => <TeacherSplit
        {...memberControls}
        groupId={groupId}
        session={session}
        origin={process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? origin}
      />}
      embedded
      Button={memberControls.Button}
      Line={memberControls.Line}
      session={session}
      origin={origin}
      webOrigin={process.env.EXPO_PUBLIC_WEB_ORIGIN}
    />
  </>;

  return <PhoneCircle.Provider value={{ photos, location, footer }}>
    <Groups
      Layout={PhoneCircleLayout}
      Chat={GroupChat}
      Events={GroupEvents}
      Polls={GroupPolls}
      {...memberControls}
      MapView={Park}
      session={session}
      Expenses={GroupExpenses}
      Calls={GroupCalls}
      openGroup={openGroup}
      openUrl={openUrl}
      circlesChanged={circlesChanged}
      reportOrigin={origin}
      origin={origin}
      webOrigin={process.env.EXPO_PUBLIC_WEB_ORIGIN}
      locationOrigin={origin}
      availabilityOrigins={{
        calls: process.env.EXPO_PUBLIC_CALLS_ORIGIN ?? origin,
        chat: origin,
        events: process.env.EXPO_PUBLIC_EVENTS_ORIGIN ?? origin,
        expenses: process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? origin,
        location: process.env.EXPO_PUBLIC_LOCATION_ORIGIN ?? origin,
        media: process.env.EXPO_PUBLIC_MEDIA_ORIGIN ?? origin,
      }}
      feed={{
        platform: 'mobile',
        origin,
        socketUrl: origin.replace(/^https:/, 'wss:') + '/v1/realtime/socket',
      }}
    />
  </PhoneCircle.Provider>;
}
