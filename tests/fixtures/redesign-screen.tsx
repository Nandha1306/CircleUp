import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RealtimeMemberApp, memberWebControls } from '../../apps/web/RealtimeMemberApp';
import { Groups } from '../../packages/groups-ui/Groups';
import { CircleInvitation } from '../../apps/web/features/CircleInvitation';
import { CircleLayout } from '../../apps/web/features/CircleLayout';
import { CircleSummary } from '../../apps/web/features/CircleSummary';
import { BlockedPeople } from '../../packages/member-ui/BlockedPeople';
import { GroupEvents } from '../../apps/web/features/GroupEvents';
import { GroupExpenses } from '../../apps/web/features/GroupExpenses';
import { MoneyLayout } from '../../apps/web/features/MoneyLayout';
import { MemberProfile } from '../../apps/web/features/MemberProfile';
import { FamilyPage } from '../../apps/web/features/FamilyPage';
import { FamilyPanel } from '../../apps/web/features/FamilyPanel';
import { createGuardianApi, ParentLinking } from '../../packages/member-ui/guardians';
import { Classes } from '../../packages/groups-ui/Classes';
import { OfflineNotice } from '../../apps/web/features/OfflineNotice';
import type { MemberSession, MemberSessionAccess } from '../../packages/member-ui/session';

// Synthetic credentials and data are confined to this browser test fixture.
const session = {
  identity: { userId: 'fixture-user', sessionId: 'fixture-session', email: 'fixture@example.test', expiresAt: Date.now() + 3600000 },
  access: async () => 'fixture-only',
} as MemberSessionAccess;
const availability = { calls: true, chat: true, events: true, expenses: true, location: true, media: true };
function Dashboard() {
  const [groupId, setGroupId] = useState('first');
  const [opened, open] = useState('Today');
  return <main className="cu-shell member-app" style={{ padding: 24 }}>
    <h1>{opened}</h1>
    <button onClick={() => setGroupId('second')}>Switch circle</button>
    <CircleSummary groupId={groupId} session={session} availability={availability} open={open} />
    <MoneyLayout status={null} currency="INR" selfId="fixture-user" balances={[{ userId: 'fixture-user', netMinor: '143334' }]}
      payments={[{ fromUserId: 'peer', toUserId: 'fixture-user', amountMinor: '143334' }]} name={id => id} settle={<p>Fixture payments</p>} history={<p>Fixture payment history</p>}
      expenses={<p>Fixture expenses</p>} add={<label>Expense name<input /></label>} />
  </main>;
}
function CirclesFixture() {
  return <main className="cu-shell member-app"><div className="member-workspace"><nav aria-label="Workspace"><div id="circle-list-slot" /></nav><section aria-label="Groups"><Groups origin="" session={session} Layout={CircleLayout} InvitationCard={CircleInvitation} MapView={() => null}
    {...memberWebControls}
  /></section></div></main>;
}
function EventsFixture() {
  return <main className="cu-shell member-app" style={{ padding: 24 }}><GroupEvents groupId="fixture" groupName="Fixture circle" session={session}
    origin="" version={0} members={[{ userId: 'fixture-user', role: 'owner', displayName: 'Fixture member' }]} /></main>;
}
const profileSession = { ...session, sessionEpoch: 1,
  profile: async (displayName?: string) => ({ id: 'fixture-user', email: 'fixture@example.test', displayName: displayName ?? 'Fixture member', region: 'IN', teacher: false, dateOfBirthLocked: true }),
} as MemberSession;
const query = new URLSearchParams(location.search);
const guardianApi = createGuardianApi({ origin: '', platform: 'web', access: async () => 'fixture-only', refresh: async () => {} });
function GuardianFixture() {
  return <main className="cu-shell member-app" style={{ padding: 24 }}><ParentLinking {...memberWebControls}
    api={guardianApi} waiting={false} Panel={FamilyPanel} /></main>;
}
function ClassesFixture() {
  return <main className="cu-shell member-app" style={{ padding: 24 }}><Classes origin="" session={session}
    Button={memberWebControls.Button} Field={memberWebControls.Field} Line={memberWebControls.Line} Panel={FamilyPanel} /></main>;
}
createRoot(document.getElementById('root')!).render(query.has('classes') ? <ClassesFixture /> : query.has('guardian') ? <GuardianFixture /> : query.has('money') ? <main className="cu-shell member-app" style={{ padding: 24 }}><h1>Money</h1><GroupExpenses {...memberWebControls} session={session} groupId="money-fixture" members={[{ userId: 'fixture-user', role: 'owner', displayName: 'Fixture owner' }, { userId: 'peer', role: 'member', displayName: 'Fixture peer' }]} /></main> : query.has('family') ? <main className="cu-shell member-app" style={{ padding: 24 }}><h1>Family</h1><FamilyPage session={session} controls={memberWebControls} parentLinks={<p>Parent link fixture</p>} /></main> : query.has('account') ? <main className="cu-shell member-app" style={{ padding: 24 }}><OfflineNotice /><MemberProfile session={profileSession} /></main> : query.has('blocked') ? <main className="cu-shell member-app" style={{ padding: 24 }}><h1>Blocked people</h1><BlockedPeople session={session} origin="" {...memberWebControls} /></main> : query.has('events') ? <EventsFixture /> : query.has('today') ? <Dashboard /> : query.has('circles') ? <CirclesFixture /> : <RealtimeMemberApp />);
