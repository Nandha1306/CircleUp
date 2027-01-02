import { api, feedback, bindMemberSession } from '../../packages/browser/api';
import type { MemberSession } from '../../packages/member-ui/session';
import { MemberAlbums } from './features/MemberAlbums';
import { MemberProfile } from './features/MemberProfile';
import { Inbox } from './features/notifications/Inbox';
import { stopBrowserPush } from './features/notifications/browserPush';
import { Park } from './Park';
import { OfflineNotice } from './features/OfflineNotice';
import { CircleInvitation } from './features/CircleInvitation';
import { CircleLayout } from './features/CircleLayout';
import { browserLocationBridge } from './location-bridge';
import { GroupChat } from './features/GroupChat';
import { GroupEvents } from './features/GroupEvents';
import { GroupPolls } from './features/GroupPolls';
import { GroupCalls } from './features/GroupCalls';
import { CallRingingProvider, RingingBar, useCallRinging } from './features/CallRinging';
import { GroupExpenses } from './features/GroupExpenses';
import React, { useContext, useEffect, useMemo, useState } from 'react';
import { createGuardianApi, ParentLinking } from '../../packages/member-ui/guardians';
import { circlesChanged } from '../../packages/calls-ui/ringer';
import { Groups } from '../../packages/groups-ui/Groups';
import { memberCount as countMembers } from '../../packages/groups-ui/member-count';
import { FamilyPage } from './features/FamilyPage';
import { FamilyPanel, ClassStudentRow } from './features/FamilyPanel';
import { Classes } from '../../packages/groups-ui/Classes';
import { TeacherSplit } from '../../packages/expenses-ui/TeacherSplit';
import './groups.css';
import './member.css';
import './theme.css';
import './redesign.css';
import { Workspace, WorkspacePageVisible, WorkspacePollTarget, takeInvite } from '../../packages/browser/Workspace';
import { useUnread } from '../../packages/browser/useUnread';
import { MemberAuthFrame } from './features/MemberAuthFrame';
import { MemberSignIn, type SignInControls } from '../../packages/member-ui/SignIn';

/** Shared family and class records use the same calm surface as circle member lists. */
function MemberRecordCard({ children }: { children?: React.ReactNode }) {
  return <article className="member-record-card">{children}</article>;
}

/** The web versions of the text, input and button that the shared screens expect. */
const controls: SignInControls = {
  Line: ({ text, tone }) => <p role={tone === 'error' ? 'alert' : 'status'} className={tone === 'error' ? 'auth-error' : undefined}>{text}</p>,
  Field: ({ label, value, change, multiline, numeric, disabled }) => <label>
    {label}
    {multiline
      ? <textarea rows={6} disabled={disabled} value={value} onChange={event => change(event.target.value)} />
      : <input
          disabled={disabled}
          maxLength={label === 'Verification code' ? 6 : undefined}
          type={label === 'Email' || label === 'Parent email' ? 'email' : label.startsWith('Date of birth') ? 'date' : 'text'}
          autoComplete={label === 'Email' || label === 'Parent email' ? 'email' : label === 'Verification code' ? 'one-time-code' : undefined}
          inputMode={numeric ? label === 'Verification code' ? 'numeric' : 'decimal' : undefined}
          value={value}
          onChange={event => change(event.target.value)}
        />}
  </label>,
  Button: ({ label, press, disabled }) => {
    const consent = label === 'I accept the terms and privacy policy' || label === 'Terms and privacy policy accepted';
    if (consent) return <label className="sign-in-consent">
      <input type="checkbox" disabled={disabled} checked={label === 'Terms and privacy policy accepted'} onChange={press} />
      I accept the terms and privacy policy
    </label>;
    const secondary = ['Cancel pending request', 'Check approval', 'Add another parent', 'Sign out', 'Delete account', 'Back to parent approval'].includes(label) || label === 'Use a different email' || label === 'Resend code' || label.startsWith('New code in');
    const destructive = ['Delete circle', 'Confirm delete circle', 'Confirm remove member', 'Confirm leave circle'].includes(label);
    const primary = ['Create group', 'Create invitation', 'Rename circle', 'Confirm roster group'].includes(label);
    return <button className={secondary ? 'sign-in-secondary' : undefined} data-intent={destructive ? 'danger' : primary ? 'primary' : undefined}
      disabled={disabled} onClick={press}>{label}</button>;
  },
};

export const memberWebControls = controls;

/** The parent-link section for the signed-in web member. */
function MemberParentLinks({ session }: { session: MemberSession }) {
  const epoch = session.sessionEpoch;

  const api = useMemo(
    () =>
      createGuardianApi({
        origin: import.meta.env.VITE_IDENTITY_ORIGIN ?? '',
        platform: 'web',
        access: signal => session.guardianAccess(signal),
        refresh: async signal => {
          await session.refresh(signal);
        },
        current: () => session.sessionEpoch === epoch && Boolean(session.identity),
        unauthorized: () => session.dispose(),
      }),
    [session, epoch],
  );

  return <ParentLinking key={epoch} {...controls} api={api} waiting={false} Panel={FamilyPanel} />;
}

/** The web card for one circle in the list. */
const GroupCard = ({
  name,
  memberCount,
  status,
  disabled,
  open,
}: {
  name: string;
  memberCount: number;
  status: string;
  disabled: boolean;
  open(): void;
}) => <article className="member-circle-card">
  <h2>{name}</h2>
  <p>
    {countMembers(memberCount)} · {status}
  </p>
  <button disabled={disabled} onClick={open}>
    Open circle
  </button>
  {status === 'forming' && <p>
    Events will appear when this circle reaches its minimum membership. The owner can open the circle to
    invite more members.
  </p>}
  {status === 'active' && <p>Open this circle to see Events below the circle list.</p>}
</article>;

/** Home page: a summary of your circles. */
export function Home() {
  const visible = useContext(WorkspacePageVisible);
  const [groups, setGroups] = useState<{ id: string; name: string; memberCount: number }[]>();
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);

  // The workspace keeps this page mounted, so read the circles again each time it is shown.
  useEffect(() => {
    if (!visible) return;

    let active = true;

    void api<{ items: { id: string; name: string; memberCount: number }[] }>('/groups')
      .then(page => {
        if (!active) return;

        setGroups(page.items);
        setError('');
      })
      .catch(error => {
        if (active) setError(feedback(error));
      });

    return () => {
      active = false;
    };
  }, [visible, attempt]);

  return <>
    <div className="member-hero">
      <h2>Your people. Your circle.</h2>
      <p>Good things happen together.</p>
    </div>
    {error && !groups ? <div role="alert">
      {error}
      <button
        onClick={() => {
          setError('');
          retry(value => value + 1);
        }}
      >
        Try again
      </button>
    </div> : !groups ? <p role="status">Loading your circles…</p> : groups.length === 0 ? <p>
      Your next circle starts here. Open My circles to create or join one.
    </p> : <div className="circle-cards">
      {groups.map(group => <article key={group.id}>
        <h2>{group.name}</h2>
        <p>{countMembers(group.memberCount)}</p>
        <p>Open My circles to view members and share your location.</p>
      </article>)}
    </div>}
  </>;
}

/** Read the live-update addresses; the defaults exist only in a browser. */
const liveFeed = () => ({
  platform: 'web' as const,
  origin: import.meta.env.VITE_REALTIME_ORIGIN ?? window.location.origin,
  socketUrl:
    import.meta.env.VITE_REALTIME_SOCKET ??
    new URL('/v1/realtime/socket', location.href).href.replace(/^http/, 'ws'),
});

/** Open WhatsApp links in a new tab and hand mailto or sms links to the device app without leaving this page. */
function openUrl(url: string) {
  if (url.startsWith('https://')) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }

  if (url.startsWith('mailto:') || url.startsWith('sms:')) {
    location.assign(url);
  }
}

/** The circles screen, which also opens the circle of a call that was just answered. */
function MemberGroups({ session, token }: { session: MemberSession; token: string }) {
  const openGroup = useCallRinging()?.answering?.groupId;
  const openPoll = useContext(WorkspacePollTarget);

  return <Groups
    {...controls}
    Layout={CircleLayout}
    InvitationCard={CircleInvitation}
    MapView={Park}
    locationBridge={browserLocationBridge}
    arrivalAlerts
    GroupCard={GroupCard}
    initial={token}
    session={session}
    Calls={GroupCalls}
    Expenses={GroupExpenses}
    Chat={GroupChat}
    Events={GroupEvents}
    Polls={GroupPolls}
    openGroup={openGroup}
    openPoll={openPoll}
    openUrl={openUrl}
    circlesChanged={circlesChanged}
    reportOrigin=""
    origin={import.meta.env.VITE_GROUPS_ORIGIN ?? ''}
    availabilityOrigins={{
      calls: import.meta.env.VITE_CALLS_ORIGIN ?? '',
      chat: import.meta.env.VITE_GROUPS_ORIGIN ?? '',
      events: '',
      expenses: import.meta.env.VITE_EXPENSES_ORIGIN ?? '',
      location: import.meta.env.VITE_LOCATION_ORIGIN ?? '',
      media: import.meta.env.VITE_MEDIA_ORIGIN ?? '',
    }}
    webOrigin={location.origin}
    locationOrigin={import.meta.env.VITE_LOCATION_ORIGIN ?? ''}
    feed={liveFeed()}
  />;
}

/** The signed-in web app: all menu pages plus incoming-call ringing. */
function MemberWorkspace({ session, token }: { session: MemberSession; token: string }) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const release = bindMemberSession(session);
    setReady(true);
    return release;
  }, [session]);

  const { unread, refresh } = useUnread(ready);

  // The next person on this browser must not get this member's notices.
  useEffect(() => session.onBeforeLogout(stopBrowserPush), [session]);

  if (!ready) return <p role="status">Opening workspace…</p>;

  const groups = <MemberGroups session={session} token={token} />;

  return <div className="member-workspace">
    <OfflineNotice />
    <CallRingingProvider session={session} feed={liveFeed()}>
      <Workspace
        actions={<><div id="circle-list-slot" /><RingingBar /></>}
        initial="Groups"
        labels={{
          Groups: 'My circles',
          Location: 'Live location',
          Albums: 'Memories',
          Inbox: 'Notifications',
        }}
        unread={{ Inbox: unread }}
        // One circles screen for both, so a call or share is never running twice.
        sameAs={{ Location: 'Groups' }}
        pages={{
          Home: <Home />,
          Groups: groups,
          Location: <>
            <div className="member-hero">
              <h2>Live location</h2>
              <p>Share your whereabouts on your terms.</p>
            </div>
            {groups}
          </>,
          Family: <>
            <div className="member-hero">
              <h2>Family</h2>
              <p>See the circles your teens are in and answer their requests.</p>
            </div>
            <FamilyPage session={session} controls={controls} parentLinks={<MemberParentLinks session={session} />} />
          </>,
          Classes: <>
            <div className="member-hero">
              <h2>Classes</h2>
              <p>See who has joined your school classes and who is still waiting.</p>
            </div>
            <Classes
              Card={MemberRecordCard}
              StudentRow={ClassStudentRow}
              Panel={FamilyPanel}
              Field={controls.Field}
              renderSplit={groupId => <TeacherSplit
                {...controls}
                groupId={groupId}
                session={session}
                origin={import.meta.env.VITE_EXPENSES_ORIGIN ?? ''}
              />}
              Button={controls.Button}
              Line={controls.Line}
              session={session}
              origin={import.meta.env.VITE_GROUPS_ORIGIN ?? ''}
              webOrigin={location.origin}
            />
          </>,
          Albums: <MemberAlbums />,
          Inbox: <Inbox
            changed={refresh}
            sessionKey={session.identity
              ? session.identity.userId + '/' + session.identity.sessionId
              : ''}
          />,
          Profile: <MemberProfile session={session} />,
        }}
      />
    </CallRingingProvider>
  </div>;
}

/** Root of the member web app: sign in first, then show the workspace. */
export function RealtimeMemberApp() {
  const [token, setToken] = useState(() =>
    takeInvite(new URL(location.href), () => history.replaceState(null, '', '/')),
  );

  return <main className="cu-shell member-app">
    <header>
      <strong>CircleUp</strong>
    </header>
    <MemberSignIn
      {...controls}
      frame={(content, step) => <MemberAuthFrame step={step}>{content}</MemberAuthFrame>}
      ended={() => setToken('')}
      platform="web"
      origin={import.meta.env.VITE_IDENTITY_ORIGIN ?? ''}
    >
      {session => <MemberWorkspace session={session} token={token} />}
    </MemberSignIn>
  </main>;
}
