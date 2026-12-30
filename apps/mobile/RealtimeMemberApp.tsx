import { GroupPolls } from './features/GroupPolls';
import { Park } from './Park';
import { openUrl } from './openUrl';
import React from 'react';
import { ScrollView, Text, TextInput } from 'react-native';
import { Groups } from '../../packages/groups-ui/Groups';
import { memberControls as controls } from './MemberControls';
import { MemberSignIn } from '../../packages/member-ui/SignIn';
import { GroupChat } from './features/GroupChat';
import { GroupExpenses } from './features/shell/GroupExpenses';
import { MemberParentLinks } from './features/shell/MemberParentLinks';
import { ExportMyData } from './features/shell/ExportMyData';
import { DeleteMyAccount } from './features/shell/DeleteMyAccount';
import { colours, Pill } from './features/shell/phoneUi';

/** The expenses panel pointed at the local Expenses service unless an address is configured. */
function RealtimeExpenses(props: React.ComponentProps<typeof GroupExpenses>) {
  return <GroupExpenses {...props} origin={process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? 'http://127.0.0.1:8108'} />;
}

/** The polls panel pointed at the local Events service unless an address is configured. */
function RealtimePolls(props: React.ComponentProps<typeof GroupPolls>) {
  return <GroupPolls {...props} origin={process.env.EXPO_PUBLIC_EVENTS_ORIGIN ?? 'http://127.0.0.1:8110'} />;
}

/** Development app that connects directly to each local service, with real member sign-in. */
export default function RealtimeMemberApp() {
  const origins = [
    process.env.EXPO_PUBLIC_IDENTITY_ORIGIN,
    process.env.EXPO_PUBLIC_GROUPS_ORIGIN,
    process.env.EXPO_PUBLIC_LOCATION_ORIGIN,
    process.env.EXPO_PUBLIC_REALTIME_ORIGIN,
    process.env.EXPO_PUBLIC_EXPENSES_ORIGIN,
    process.env.EXPO_PUBLIC_EVENTS_ORIGIN,
  ];

  if (
    !__DEV__ &&
    (origins.some(origin => !origin?.startsWith('https://')) ||
      !process.env.EXPO_PUBLIC_REALTIME_SOCKET?.startsWith('wss://'))
  ) {
    return <Text>Configure secure member service connections before opening this screen.</Text>;
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 24, paddingVertical: 60, gap: 12 }}>
      <Text style={{ fontSize: 32, fontWeight: '700', color: colours.navy }}>CircleUp</Text>
      {__DEV__ && process.env.EXPO_PUBLIC_MEMBER_DEMO === '1' ? (
        <Groups
          MapView={Park}
          origin="http://127.0.0.1:8102"
          Line={({ text }) => (
            <Text accessibilityLiveRegion="polite" style={{ fontSize: 18, fontWeight: '600' }}>
              {text}
            </Text>
          )}
          Field={({ label, value, change }) => (
            <TextInput
              accessibilityLabel={label}
              placeholder={label}
              value={value}
              onChangeText={change}
              autoCapitalize="none"
              style={{
                padding: 14,
                borderWidth: 1,
                borderRadius: 10,
                borderColor: colours.inputBorder,
              }}
            />
          )}
          Button={({ label, press, disabled }) => (
            <Pill label={label} press={press} disabled={disabled} />
          )}
        />
      ) : (
        <MemberSignIn
          {...controls}
          platform="mobile"
          origin={process.env.EXPO_PUBLIC_IDENTITY_ORIGIN ?? 'http://127.0.0.1:8101'}
        >
          {session => <>
            <MemberParentLinks
              session={session}
              origin={process.env.EXPO_PUBLIC_IDENTITY_ORIGIN ?? 'http://127.0.0.1:8101'}
            />
            <ExportMyData
              sessionKey={session.sessionEpoch}
              access={signal => session.access(signal)}
              current={() => Boolean(session.identity)}
              origins={{
                identity: process.env.EXPO_PUBLIC_IDENTITY_ORIGIN ?? 'http://127.0.0.1:8101',
                groups: process.env.EXPO_PUBLIC_GROUPS_ORIGIN ?? 'http://127.0.0.1:8102',
                location: process.env.EXPO_PUBLIC_LOCATION_ORIGIN ?? 'http://127.0.0.1:8105',
                media: 'http://127.0.0.1:8106',
                notifications: 'http://127.0.0.1:8107',
                expenses: process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? 'http://127.0.0.1:8108',
                calls: 'http://127.0.0.1:8109',
                events: process.env.EXPO_PUBLIC_EVENTS_ORIGIN ?? 'http://127.0.0.1:8110',
              }}
            />
            <DeleteMyAccount
              sessionKey={session.sessionEpoch}
              identityOrigin={process.env.EXPO_PUBLIC_IDENTITY_ORIGIN ?? 'http://127.0.0.1:8101'}
              groupsOrigin={process.env.EXPO_PUBLIC_GROUPS_ORIGIN ?? 'http://127.0.0.1:8102'}
              session={session}
              signedOut={notice => session.endWithNotice(notice)}
              current={() => Boolean(session.identity)}
            />
            <Groups
              {...controls}
              MapView={Park}
              session={session}
              Chat={GroupChat}
              Expenses={RealtimeExpenses}
              Polls={RealtimePolls}
              openUrl={openUrl}
              reportOrigin="http://127.0.0.1:8111"
              origin={process.env.EXPO_PUBLIC_GROUPS_ORIGIN ?? 'http://127.0.0.1:8102'}
              availabilityOrigins={{
                calls: process.env.EXPO_PUBLIC_CALLS_ORIGIN ?? process.env.EXPO_PUBLIC_GROUPS_ORIGIN ?? 'http://127.0.0.1:8102',
                chat: process.env.EXPO_PUBLIC_GROUPS_ORIGIN ?? 'http://127.0.0.1:8102',
                events: process.env.EXPO_PUBLIC_EVENTS_ORIGIN ?? 'http://127.0.0.1:8110',
                expenses: process.env.EXPO_PUBLIC_EXPENSES_ORIGIN ?? 'http://127.0.0.1:8108',
                location: process.env.EXPO_PUBLIC_LOCATION_ORIGIN ?? 'http://127.0.0.1:8105',
                media: process.env.EXPO_PUBLIC_MEDIA_ORIGIN ?? process.env.EXPO_PUBLIC_GROUPS_ORIGIN ?? 'http://127.0.0.1:8102',
              }}
              webOrigin={process.env.EXPO_PUBLIC_WEB_ORIGIN}
              locationOrigin={process.env.EXPO_PUBLIC_LOCATION_ORIGIN ?? 'http://127.0.0.1:8105'}
              feed={{
                platform: 'mobile',
                origin: process.env.EXPO_PUBLIC_REALTIME_ORIGIN ?? 'http://127.0.0.1:8104',
                socketUrl:
                  process.env.EXPO_PUBLIC_REALTIME_SOCKET ?? 'ws://127.0.0.1:8104/v1/realtime/socket',
              }}
            />
          </>}
        </MemberSignIn>
      )}
    </ScrollView>
  );
}
