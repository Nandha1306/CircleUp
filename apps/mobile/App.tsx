import { ConnectedPolls } from './features/shell/ConnectedPolls';
import { ConnectedChat } from './features/shell/ConnectedChat';
import { ConnectedEvents } from './features/shell/ConnectedEvents';
import { ConnectedGroups } from './features/shell/ConnectedGroups';
import { createNativeSharing } from './features/location/native';
import { LocationScreen } from './features/location/LocationScreen';
import { createMediaClient } from '../../packages/media-client';
import { AlbumScreen } from './features/photos/AlbumScreen';
import { readMemberIdentity } from '../../packages/member-ui/session';
import React, { useEffect, useMemo } from 'react';
import { SafeAreaView, Text } from 'react-native';
import { createMobileApi } from './features/auth/api';
import { mobileConfig } from './features/auth/config';
import { LoginController } from './features/auth/controller';
import { phoneSessionStore } from './features/auth/session-store';
import { LoginShell } from './features/auth/LoginShell';
import LocalGroupsDemo from './LocalGroupsDemo';
import RealtimeMemberApp from './RealtimeMemberApp';
import { selectMobileHost } from './features/hostSelection';
import { colours } from './features/shell/phoneUi';
import { useInvitationLink, InvitationLinkNotice } from './features/links/InvitationLink';
import { OfflineHost } from './features/shell/OfflineHost';

/** Show a circle's album, with folder controls only for its owner. */
function GroupAlbum({
  client,
  group,
  ownerId,
  controller,
}: {
  client: ReturnType<typeof createMediaClient>;
  group: string;
  ownerId: string;
  controller: LoginController;
}) {
  const [userId, setUserId] = React.useState<string>();

  useEffect(() => {
    let active = true;
    setUserId(undefined);

    void controller
      .accessToken()
      .then(token => {
        if (active) setUserId(readMemberIdentity(token).userId);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [controller, group, controller.sessionEpoch]);

  return (
    <AlbumScreen client={client} group={group} canManage={Boolean(userId && ownerId === userId)} />
  );
}

/** Choose the demo or signed-in app and connect its services. */
export default function App() {
  return <OfflineHost><AppContent /></OfflineHost>;
}

/** Select the existing app host without replacing it when connectivity changes. */
function AppContent() {
  const inviteLink = useInvitationLink();
  const host = selectMobileHost(
    __DEV__,
    process.env.EXPO_PUBLIC_REALTIME_MEMBER,
    process.env.EXPO_PUBLIC_GROUPS_DEMO,
  );

  // Build once per mounted application. Production requires an explicit HTTPS
  // gateway; a configuration failure never silently switches to mock data.
  const setup = useMemo(() => {
    try {
      const config = mobileConfig(
        __DEV__,
        process.env.EXPO_PUBLIC_API_BASE_URL,
        process.env.EXPO_PUBLIC_API_MODE,
        process.env.EXPO_PUBLIC_CONSENT_VERSION,
      );

      const controller = new LoginController(
        createMobileApi(config.baseUrl),
        undefined,
        config.mode === 'gateway' ? phoneSessionStore : undefined,
      );
      const origin = new URL(config.baseUrl).origin;

      const media = createMediaClient(
        config.baseUrl,
        () => controller.accessToken(),
        fetch,
        undefined,
        config.mode === 'gateway'
          ? {
              platform: 'mobile',
              origin,
              socketUrl: origin.replace(/^http/, 'ws') + '/v1/realtime/socket',
            }
          : undefined,
      );

      return { config, controller, sharing: createNativeSharing(controller), media };
    } catch {
      return undefined;
    }
  }, []);

  useEffect(
    () => () => {
      void setup?.sharing.dispose().catch(() => {});
    },
    [setup],
  );

  // A closed app, a crash or a phone that is short of memory must not cost the member a new sign-in.
  useEffect(() => {
    void setup?.controller.restore();
  }, [setup]);

  useEffect(() => setup?.controller.onSessionCleared(() => {
    // A failed initial restore must not discard a just-opened cold-start link.
    const screen = setup.controller.snapshot().screen;
    if (screen === 'groups' || screen === 'waiting') inviteLink.clear();
  }), [setup, inviteLink.clear]);

  if (host === 'realtime-member') return <RealtimeMemberApp />;
  if (host === 'groups-demo') return <LocalGroupsDemo />;
  if (!setup)
    return (
      <SafeAreaView
        style={{ flex: 1, justifyContent: 'center', padding: 28, backgroundColor: '#ffffff' }}
      >
        <Text style={{ fontSize: 26, color: colours.navy, fontWeight: '700' }}>CircleUp</Text>
        <Text style={{ marginTop: 14, color: colours.muted, lineHeight: 24 }}>
          The app cannot connect yet. Please contact support to check the connection settings.
        </Text>
      </SafeAreaView>
    );
  return <>
    <InvitationLinkNotice invalid={inviteLink.invalid} dismiss={inviteLink.clear} />
    <LoginShell
      invitation={inviteLink.pending}
      invitationHandled={inviteLink.clear}
      controller={setup.controller}
      config={setup.config}
      community={
        setup.config.mode === 'gateway'
          ? openGroup => (
              <ConnectedGroups
                controller={setup.controller}
                baseUrl={setup.config.baseUrl}
                openGroup={openGroup}
                photos={group => (
                  <GroupAlbum
                    key={group.id}
                    group={group.id}
                    ownerId={group.ownerId}
                    client={setup.media}
                    controller={setup.controller}
                  />
                )}
                location={group => (
                  <LocationScreen key={group.id} sharing={setup.sharing} group={group.id} name={group.name} />
                )}
              />
            )
          : undefined
      }
      slots={{
        polls: setup.config.mode === 'gateway' ? (group, openPoll) => (
          <ConnectedPolls
            key={group.id}
            controller={setup.controller}
            origin={new URL(setup.config.baseUrl).origin}
            group={group}
            initialPollId={openPoll?.groupId === group.id ? openPoll.pollId : undefined}
            initialPollRequest={openPoll?.groupId === group.id ? openPoll.requestId : undefined}
            readOnly={group.status !== 'active'}
          />
        ) : undefined,
        chat: setup.config.mode === 'gateway' ? group => (
          <ConnectedChat
            key={group.id}
            controller={setup.controller}
            origin={new URL(setup.config.baseUrl).origin}
            group={group}
          />
        ) : undefined,
        events:
          setup.config.mode === 'gateway'
            ? group => (
                <ConnectedEvents
                  key={group.id}
                  controller={setup.controller}
                  origin={new URL(setup.config.baseUrl).origin}
                  group={group}
                />
              )
            : undefined,
        location: group => (
          <LocationScreen
            key={group.id}
            sharing={setup.sharing}
            group={group.id}
            name={group.name}
          />
        ),
        photos: group => (
          <GroupAlbum
            key={group.id}
            group={group.id}
            ownerId={group.ownerId}
            client={setup.media}
            controller={setup.controller}
          />
        ),
      }}
    />
  </>;
}
