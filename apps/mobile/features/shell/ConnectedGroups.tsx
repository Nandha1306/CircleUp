import React, { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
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
import { FamilyPanel, ClassStudentRow } from './FamilyPanel';
import { controllerGuardianApi } from '../auth/parent-links';
import { ExportMyData } from './ExportMyData';
import { DeleteMyAccount } from './DeleteMyAccount';
import { CircleInvitation } from './CircleInvitation';
import { PhoneCircle, PhoneCircleLayout } from './PhoneCircleLayout';
import { legalSummary } from '../../../../packages/member-ui/legal-summary';
import { BlockedPeople } from '../../../../packages/member-ui/BlockedPeople';
import { Pill, colours } from './phoneUi';
import { MobileProfile } from '../auth/MobileProfile';

function MemberRecordCard({ children }: { children?: React.ReactNode }) {
  return <View style={{ gap: 12, padding: 18, borderWidth: 1, borderColor: colours.border, borderRadius: 18, backgroundColor: '#fff' }}>{children}</View>;
}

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
  const [familySection, setFamilySection] = useState<'children' | 'payments' | 'classes'>('children');
  const [accountPage, setAccountPage] = useState<'Profile' | 'Blocked' | 'Parent link' | 'My data' | 'Delete account' | 'Terms'>('Profile');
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
    <View style={{ gap: 12, padding: 16, borderWidth: 1, borderColor: colours.border, borderRadius: 18, backgroundColor: '#fff' }}>
      <Text accessibilityRole="header" style={{ color: colours.navy, fontSize: 22, fontWeight: '700' }}>Your account</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(['Profile', 'Blocked', 'Parent link', 'My data', 'Delete account', 'Terms'] as const).map(name => <Pill key={name} label={name} chosen={accountPage === name} press={() => setAccountPage(name)} />)}
      </View>
      {accountPage === 'Profile' && <MobileProfile key={'profile/' + guardianEpoch} controller={controller} baseUrl={baseUrl} />}
      {accountPage === 'Terms' && <View style={{ gap: 12 }}><Text accessibilityRole="header" style={{ color: colours.navy, fontSize: 20, fontWeight: '700' }}>Terms and privacy</Text>{legalSummary.map(section => <View key={section.title} style={{ gap: 6 }}><Text style={{ color: colours.navy, fontWeight: '700' }}>{section.title}</Text><Text style={{ color: colours.muted, lineHeight: 22 }}>{section.text}</Text></View>)}</View>}
      {accountPage === 'Blocked' && <BlockedPeople session={session} origin={origin} {...memberControls} />}
    {accountPage === 'Parent link' && <ParentLinking key={guardianEpoch} {...memberControls} api={guardianApi} waiting={false} />}
    {accountPage === 'My data' && <ExportMyData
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
    }
    {accountPage === 'Delete account' && <DeleteMyAccount
      sessionKey={guardianEpoch}
      identityOrigin={origin}
      groupsOrigin={origin}
      session={session}
      signedOut={notice => controller.endForDeletion(notice)}
      current={() => controller.sessionEpoch === guardianEpoch}
    />
    }
    </View>
    <View style={{ gap: 14 }}>
    <Text accessibilityRole="header" style={{ color: colours.navy, fontSize: 22, fontWeight: '700' }}>Family and classes</Text>
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{(['children', 'payments', 'classes'] as const).map(name => <Pill key={name}
      label={{ children: 'Children', payments: 'Payments', classes: 'Classes' }[name]} chosen={familySection === name} press={() => setFamilySection(name)} />)}</View>
    {familySection !== 'classes' && <Family
      section={familySection}
      Panel={FamilyPanel}
      Card={MemberRecordCard}
      Button={memberControls.Button}
      Line={memberControls.Line}
      session={session}
      origin={origin}
      notificationsOrigin={process.env.EXPO_PUBLIC_NOTIFICATIONS_ORIGIN ?? origin}
      expensesOrigin={process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? origin}
    />
    }
    {familySection === 'classes' && <Classes
      Card={MemberRecordCard}
      StudentRow={ClassStudentRow}
      Panel={FamilyPanel}
      Field={memberControls.Field}
      renderSplit={groupId => <TeacherSplit
        {...memberControls}
        groupId={groupId}
        session={session}
        origin={process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? origin}
      />}
      Button={memberControls.Button}
      Line={memberControls.Line}
      session={session}
      origin={origin}
      webOrigin={process.env.EXPO_PUBLIC_WEB_ORIGIN}
    />}
    </View>
  </>;

  return <PhoneCircle.Provider value={{ photos, location, footer, origin }}>
    <Groups
      Layout={PhoneCircleLayout}
      InvitationCard={CircleInvitation}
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
