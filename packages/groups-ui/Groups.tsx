import type { ChatProps } from '../chat-ui/useChat';
import type { EventProps } from '../events-ui/screen';
import { Roster } from './RosterForm';
import { JoinApprovals } from './JoinApprovals';
import { CircleOwner } from './CircleLink';
import { MyInvites, type MyInvite } from './MyInvites';
import { Location } from '../location-ui/Location';
import type { MapProps } from '../location-ui/model';
import type { LocationBridgeFactory } from '../location-ui/LiveLocation';
import React, { useState, useEffect, useMemo, useRef, useCallback, type ComponentType } from 'react';
import { ConditionalSnapshots } from '../realtime-client/snapshots';
import type { MemberSessionAccess } from '../member-ui/session';
import { createWebClient } from '../realtime-client/web';
import { createNativeClient } from '../realtime-client/native';
import type { Snapshot } from '../location-ui/model';
import { memberName, type NamedMember } from '../member-ui/names';
import { inviteLink } from './invite-link';
import { Report } from './Report';
import { inviteEmailNote, inviteShares, inviteTarget } from './invite-share';
import { useFeatureAvailability, type CircleFeature, type FeatureOrigins } from './feature-availability';

/** A circle as the Groups service lists it. */
type Group = {
  id: string;
  name: string;
  status: string;
  memberCount: number;
  ownerId: string;
  school?: boolean;
};

type Member = NamedMember;

/** What blocking really does, as Groups, Calls and Notifications enforce it. */
export const blockConsequences = [
  'Their chat messages are hidden from you.',
  'Neither of you can call the other one-to-one.',
  'You get no notifications about what they do.',
];

/** The finished pieces of the circle screen, for a platform that arranges them its own way. */
export type CircleParts = {
  session?: MemberSessionAccess;
  groups: Group[];
  active?: Group;
  availability?: Record<CircleFeature, boolean>;
  /** Keep controls visible for a call that began before the Calls policy changed. */
  callActive?: boolean;
  /** Members of the open circle, already with the name to show. */
  people: { userId: string; name: string; role: string; self: boolean }[];
  busy: boolean;
  loaded: boolean;
  open(groupId: string): void;
  status: React.ReactNode;
  invitations: React.ReactNode;
  create: React.ReactNode;
  join: React.ReactNode;
  chat: React.ReactNode;
  events: React.ReactNode;
  polls: React.ReactNode;
  calls: React.ReactNode;
  money: React.ReactNode;
  map: React.ReactNode;
  members: React.ReactNode;
};

/** What each platform passes in: its own controls plus the optional feature panels. */
type Controls = {
  /** Arranges the circle screen; without it everything is stacked on one page. */
  Layout?: ComponentType<CircleParts>;
  MapView: ComponentType<MapProps>;
  GroupCard?: ComponentType<{
    name: string;
    memberCount: number;
    status: string;
    disabled: boolean;
    open(): void;
  }>;
  origin: string;
  availabilityOrigins?: Partial<FeatureOrigins>;
  /** Public address of the web app, used to show complete invitation links. */
  webOrigin?: string;
  Button: ComponentType<{
    label: string;
    press: () => void;
    disabled: boolean;
  }>;
  Field: ComponentType<{
    label: string;
    value: string;
    change: (s: string) => void;
  }>;
  Line: ComponentType<{ text: string }>;
  initial?: string;
  session?: MemberSessionAccess;
  locationOrigin?: string;
  locationBridge?: LocationBridgeFactory;
  arrivalAlerts?: boolean;
  feed?: { origin: string; socketUrl: string; platform: 'web' | 'mobile' };
  Chat?: ComponentType<ChatProps>;
  Events?: ComponentType<EventProps>;
  Polls?: ComponentType<EventProps & {
    initialPollId?: string;
    initialPollRequest?: number;
    readOnly?: boolean;
  }>;
  /** Only real member apps on web and mobile pass this; demo screens show no calls. */
  Calls?: ComponentType<{
    groupId: string;
    members: Member[];
    version: number;
    session: MemberSessionAccess;
    origin?: string;
    activityChanged?: (active: boolean) => void;
  }>;
  Expenses?: ComponentType<{
    groupId: string;
    members: Member[];
    session: MemberSessionAccess;
    origin: string;
    version?: number;
    Button: Controls['Button'];
    Field: Controls['Field'];
    Line: Controls['Line'];
  }>;
  /** Told when the list of active circles changes, so incoming calls are watched there too. */
  circlesChanged?: () => void;
  /** Open this circle, for example when a call from it is answered on another page. */
  openGroup?: string;
  openPoll?: { groupId: string; pollId?: string; requestId: number };
  /** Where reports are sent; without it the report button is not shown. */
  reportOrigin?: string;
  /** Opens the member's own email, SMS or WhatsApp app. */
  openUrl?: (url: string) => void;
};

/** A lost connection gives a technical message that differs per device, so members get one plain sentence. */
const connect: typeof fetch = (input, init) => fetch(input, init).catch(error => {
  if (init?.signal?.aborted) throw error;
  throw new Error('Cannot connect. Check your connection and try again.');
});

/** The circles screen shared by web and mobile; a signed-in member skips the demo user switcher. */
export function Groups({
  MapView,
  GroupCard,
  origin,
  webOrigin,
  Button,
  Field,
  Line,
  initial = '',
  session,
  locationOrigin,
  locationBridge,
  arrivalAlerts,
  feed,
  Calls,
  Chat,
  Events,
  Polls,
  Expenses,
  openGroup,
  openPoll,
  openUrl,
  reportOrigin,
  circlesChanged,
  Layout,
  availabilityOrigins,
}: Controls) {
  const [account, switchTo] = useState(1);

  if (session?.identity) {
    // A new key per login, so nothing from the previous member stays on screen.
    return <Panel
      key={session.identity.userId + '/' + session.identity.sessionId}
      {...{
        account: 0,
        MapView,
        GroupCard,
        origin,
        availabilityOrigins,
        webOrigin,
        Button,
        Field,
        Line,
        initial,
        session,
        locationOrigin,
        locationBridge,
        arrivalAlerts,
        feed,
        Calls,
        Chat,
        Events,
        Polls,
        Expenses,
        openGroup,
        openPoll,
        openUrl,
        reportOrigin,
        circlesChanged,
        Layout,
      }}
    />;
  }

  return (
    <>
      <Line text={'Local demo · User ' + account} />
      <Line text={'user' + account + '@example.test · +1202555010' + account} />
      {[1, 2, 3]
        .filter((n) => n !== account)
        .map((n) => (
          <Button key={n} label={'Switch to user ' + n} press={() => switchTo(n)} disabled={false} />
        ))}
      <Panel key={account} {...{
        account, MapView, GroupCard, origin, availabilityOrigins, webOrigin, Button, Field, Line, initial,
      }} />
    </>
  );
}

/** One user's circles: list, create, open, invite, members and the feature panels of the open circle. */
function Panel({
  account,
  MapView,
  GroupCard,
  origin,
  availabilityOrigins,
  webOrigin,
  Button,
  Field,
  Line,
  initial,
  session,
  locationOrigin,
  locationBridge,
  arrivalAlerts,
  feed,
  Calls,
  Chat,
  Events,
  Polls,
  Expenses,
  openGroup,
  openPoll,
  openUrl,
  reportOrigin,
  circlesChanged,
  Layout,
}: Controls & { account: number }) {
  const snapshots = useRef(new ConditionalSnapshots());
  const [groups, setGroups] = useState<Group[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [id, select] = useState('');
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  // The invitation form is far below the message line, so it repeats its own result.
  const [inviting, setInviting] = useState(false);
  const [inviteShare, setInviteShare] = useState<{
    groupId: string;
    links: { label: string; url: string }[];
  }>();
  const [token, setToken] = useState(initial ?? '');
  /** The invitation just created, so a layout can show it beside the button that made it. */
  const [created, setCreated] = useState<{ groupId: string; link: string }>();
  const [message, say] = useState('');
  /** What the last preview answered, kept with the link it was asked about. */
  const [preview, setPreview] = useState<{ token: string; text: string }>();
  const [busy, setBusy] = useState(false);
  /** Name of a circle that was taken away while it was open. */
  const [removed, setRemoved] = useState('');
  const [blocking, setBlocking] = useState('');
  const acting = useRef(false);
  const [confirmation, setConfirmation] = useState<{
    kind: 'remove' | 'transfer' | 'leave';
    groupId: string;
    userId?: string;
    person?: string;
  }>();
  const [activeCallGroup, setActiveCallGroup] = useState<string>();
  /** The circle on the screen now, for answers that arrive after the member opened another one. */
  const opened = useRef(id);
  opened.current = id;
  const active = groups.find((g) => g.id === id);
  const callActive = activeCallGroup === id;
  const callActivityChanged = useCallback((isActive: boolean) => {
    setActiveCallGroup(current => {
      if (isActive) return id;
      return current === id ? undefined : current;
    });
  }, [id]);

  const owner = session?.identity
    ? active?.ownerId === session.identity.userId
    : active?.ownerId.startsWith(String(account));

  const [liveSnapshot, setLiveSnapshot] = useState<Snapshot>();
  const [connection, setConnection] = useState('');
  const [updates, setUpdates] = useState(0);
  const [refreshes, setRefreshes] = useState(0);
  const [chats, setChats] = useState(0);
  const featureOrigins = useMemo<FeatureOrigins>(() => ({
    calls: availabilityOrigins?.calls ?? origin,
    chat: availabilityOrigins?.chat ?? origin,
    events: availabilityOrigins?.events ?? origin,
    expenses: availabilityOrigins?.expenses ?? origin,
    location: availabilityOrigins?.location ?? locationOrigin ?? origin,
    media: availabilityOrigins?.media ?? origin,
  }), [
    availabilityOrigins?.calls,
    availabilityOrigins?.chat,
    availabilityOrigins?.events,
    availabilityOrigins?.expenses,
    availabilityOrigins?.location,
    availabilityOrigins?.media,
    locationOrigin,
    origin,
  ]);
  const availability = useFeatureAvailability(id, session, featureOrigins, refreshes, active?.status);

  /** Call the Groups API as this user, turning error statuses into readable messages. */
  async function api(path = '', method = 'GET', body?: object, invite?: string, signal?: AbortSignal) {
    // The cached reader sends no invitation token, so previews use a plain request.
    if (method === 'GET' && !invite) {
      return snapshots.current.json(origin + '/v1/groups' + path, {
        signal,
        credentials: 'omit',
        headers: {
          Authorization: 'Bearer ' + (session ? await session.access(signal) : 'local-' + account),
        },
      }, connect);
    }

    if (method !== 'GET') snapshots.current.clear();

    const res = await connect(origin + '/v1/groups' + path, {
      method,
      signal,
      credentials: 'omit',
      headers: {
        Authorization: 'Bearer ' + (session ? await session.access(signal) : 'local-' + account),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(invite ? { 'Invite-Token': invite.split('#').pop()!.trim().replace(/^g_/, '') } : {}),
        ...(method === 'GET' ? {} : { 'Idempotency-Key': account + '-' + Date.now() + '-groups' }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!res.ok) {
      throw Object.assign(
        new Error(
          (
            {
              403: invite?.includes('g_')
                ? 'This link cannot add you. Age rules apply, and a removed member needs a personal invitation.'
                : invite
                ? session
                  ? 'Sign in with the invited email address. Joining also requires age eligibility.'
                  : 'Check the invited email or phone and switch to the matching demo user. Joining also requires age eligibility.'
                : 'This action requires permission.',
              503: 'Service unavailable. Please try again shortly.',
              404: 'Group or invite unavailable.',
              409: 'Group full, invite used or ownership change required.',
            } as Record<number, string>
          )[res.status] ?? 'Check the details and try again.',
        ),
        { status: res.status },
      );
    }

    if (res.status !== 204) return res.json();
  }

  /** Reload the circle list and the members of the chosen circle. */
  async function refresh(next = id) {
    if (next !== id) {
      setInviteShare(undefined);
      setCreated(undefined);
      setBlocking('');
    }
    const list: Group[] = (await api()).items;
    setGroups(list);
    const current = list.find((g) => g.id === next);

    setMembers(current ? (await api('/' + next + '/members')).items : []);

    // The circle must still open when the block list cannot be read.
    if (session && current) {
      const { items } = await api('/blocks').catch(() => ({ items: [] }));
      setBlocked(items.map((item: { userId: string }) => item.userId));
    }
    // The last circle's positions must not show under the next one while its feed connects.
    if (next !== id) setLiveSnapshot(undefined);
    select(current ? next : '');
    setRefreshes(count => count + 1);
  }

  /**
   * The live connection was refused. Either the member lost access, or the circle is no longer
   * active, for example because one person is left. Only the server knows which.
   */
  async function accessEnded(groupId: string, groupName: string) {
    const request = new AbortController();
    const timer = setTimeout(() => request.abort(), 3000);
    setLiveSnapshot(undefined);

    try {
      const current: Group = await api('/' + groupId, 'GET', undefined, undefined, request.signal);

      if (current.status !== 'active') {
        const { items } = await api('/' + groupId + '/members', 'GET', undefined, undefined, request.signal);
        setGroups(previous => previous.map(group => group.id === groupId ? current : group));
        if (opened.current === groupId) {
          setMembers(items);
          setConnection('');
        }
        return;
      }
    } catch {
      // No answer is treated like lost access: private content must not stay on the screen.
    } finally {
      clearTimeout(timer);
    }

    setRemoved(groupName);
    if (opened.current === groupId) {
      setMembers([]);
      select('');
    }
    setGroups(previous => previous.filter(group => group.id !== groupId));
  }

  /** Run one action with the busy indicator, showing its error message. */
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setInviting(false);
    say('');

    try {
      await fn();
    } catch (e) {
      say(e instanceof Error ? e.message : 'Could not reach Groups');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void run(() => refresh(openGroup));
  }, []);

  // Wait for the first list, so the slower of two loads cannot close the circle again.
  useEffect(() => {
    const targetGroup = openPoll?.groupId ?? openGroup;
    if (refreshes && targetGroup && targetGroup !== id) void run(() => refresh(targetGroup));
  }, [openGroup, openPoll?.requestId, refreshes > 0]);

  // One group feed refreshes membership and Location together using the same verified actor.
  useEffect(() => {
    if (!session?.identity || !feed || active?.status !== 'active') return;
    let alive = true;
    const make = feed.platform === 'web' ? createWebClient : createNativeClient;

    const client = make({
      actorKey: session.identity.userId + '/' + session.identity.sessionId,
      apiOrigin: feed.origin,
      socketUrl: feed.socketUrl,
      token: signal => session.access(signal),
      snapshot: async (groupId, signal) => {
        const [current, members, locations] = await Promise.all([
          api('/' + groupId, 'GET', undefined, undefined, signal),
          api('/' + groupId + '/members', 'GET', undefined, undefined, signal),
          snapshots.current
            .json<Snapshot>(
              (locationOrigin ?? 'http://127.0.0.1:8105') + '/v1/groups/' + groupId + '/location',
              {
                signal,
                credentials: 'omit',
                headers: { Authorization: 'Bearer ' + await session.access(signal) },
              },
            )
            .catch(error => {
              if (error.status === 403) return { shares: [], pins: [] };
              throw error;
            }),
        ]);

        return { current, members, locations };
      },
      apply: (_groupId, value) => {
        if (!alive) return;
        const data = value as { current: Group; members: { items: Member[] }; locations: Snapshot };

        setGroups(previous => previous.map(group => group.id === data.current.id ? data.current : group));
        setMembers(data.members.items);
        setLiveSnapshot(data.locations);
        setUpdates(count => count + 1);
      },
      chat: () => {
        if (alive) setChats(count => count + 1);
      },
      clear: () => {
        if (alive) void accessEnded(id, active?.name ?? 'that circle');
      },
      state: state => {
        if (alive) {
          setConnection(
            state === 'live'
              ? 'Live updates connected'
              : state === 'denied'
                ? 'Group access changed'
                : 'Refreshing live updates…',
          );
        }
      },
    });

    client.subscribe(id);

    // Leaving the circle or signing out closes the live connection.
    client.connect();

    return () => {
      alive = false;
      client.close();
    };
  }, [session, feed?.origin, feed?.socketUrl, feed?.platform, locationOrigin, id, active?.status]);

  const activeIds = groups
    .filter(group => group.status === 'active')
    .map(group => group.id)
    .sort()
    .join();

  // A joined or newly active circle can ring at once; a left one is dropped at the next regular check.
  useEffect(() => {
    if (activeIds) circlesChanged?.();
  }, [activeIds, circlesChanged]);

  // Forming groups cannot subscribe until the owner's minimum size is reached.
  useEffect(() => {
    if (!session || active?.status !== 'forming') return;
    const controller = new AbortController();
    let reading = false;

    // Status discovery may finish after a group switch; never commit that obsolete response.
    const discover = async () => {
      if (reading) return;
      reading = true;

      try {
        const list: Group[] = (await api('', 'GET', undefined, undefined, controller.signal)).items;
        if (!controller.signal.aborted) setGroups(list);
      } catch {
        /* Keep the last forming status while its provider is unavailable. */
      } finally {
        reading = false;
      }
    };

    const timer = setInterval(() => {
      void discover();
    }, 3000);

    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [session, id, active?.status]);

  /** A button that runs the given action through the busy and error handling. */
  const action = (label: string, fn: () => Promise<void>) => (
    <Button disabled={busy} label={label} press={() => void run(fn)} />
  );

  useEffect(() => { setConfirmation(undefined); setInviting(false); }, [id]);

  async function confirmMembership() {
    const pending = confirmation;
    // Guard only confirmed mutations; external navigation keeps its existing run behavior.
    if (!pending || pending.groupId !== id || acting.current) return;
    acting.current = true;
    try {
      await run(async () => {
        if (pending.kind === 'transfer') {
          await api('/' + pending.groupId + '/owner', 'PUT', { newOwnerId: pending.userId });
        } else {
          const path = pending.kind === 'leave' ? '/membership' : '/members/' + pending.userId;
          await api('/' + pending.groupId + path, 'DELETE');
        }
        setConfirmation(undefined);
        await refresh(pending.kind === 'leave' ? '' : pending.groupId);
      });
    } finally {
      acting.current = false;
    }
  }

  // Same cross-platform Line/Button pattern as CircleOwner's Delete circle prompt.
  const membershipConfirmation = confirmation?.groupId === id && <>
    <Line text={confirmation.kind === 'leave'
      ? 'Leave this circle? You will lose access to its shared content.'
      : confirmation.kind === 'transfer'
        ? 'Transfer ownership to ' + confirmation.person + '? You will become a member.'
        : 'Remove ' + confirmation.person + ' from this circle? They will lose access.'} />
    <Button label={confirmation.kind === 'leave' ? 'Confirm leave circle'
      : confirmation.kind === 'transfer' ? 'Confirm transfer ownership' : 'Confirm remove member'}
      disabled={busy} press={() => void confirmMembership()} />
    <Button label="Cancel membership action" disabled={busy} press={() => setConfirmation(undefined)} />
  </>;

  // A circle link carries a "g_" mark; a personal invitation does not.
  const circleLink = token.split('#').pop()!.trim().startsWith('g_');

  /** Join through the shared circle link, or ask the owner. */
  const join = async () => {
    const answer = await api('/join-link/join', 'POST', undefined, token);
    setToken('');
    setPreview(undefined);
    await refresh(answer.status === 'joined' ? answer.groupId : undefined);
    say(
      answer.status === 'joined'
        ? 'Joined group'
        : answer.status === 'waiting_for_parent'
          ? 'Your parent must approve this circle before you join.'
          : 'The circle owner must approve before you join.',
    );
  };

  /** Accept or decline the invitation whose token is entered. */
  const respond = (decision: string) => async () => {
    const answer = await api('/invites/response', 'POST', { decision }, token);
    setToken('');
    setPreview(undefined);
    await showAnswer(decision, answer);
  };

  /** Answer beside the preview button, because the status line is usually scrolled out of sight. */
  const showPreview = (read: () => Promise<string>) => async () => {
    setPreview(undefined);
    const text = await read().catch(error => error instanceof Error ? error.message : 'Could not reach Groups');
    setPreview({ token, text });
  };

  /** Answer an invitation from "Invitations for you"; its email was already matched by Groups. */
  const respondToMine = async (invite: MyInvite, decision: string) => {
    const answer = await api('/invites/' + invite.id + '/response', 'POST', { decision }).catch(error => {
      if (error.status === 403) throw new Error('Your age does not fit the joining rules of this circle.');
      throw error;
    });

    await showAnswer(decision, answer);
  };

  /** Reload the circles and say what the saved answer means. */
  async function showAnswer(decision: string, answer?: { status: string }) {
    await refresh();

    if (answer?.status === 'waiting_for_parent') {
      say('Your parent must approve this circle before you join.');
    } else {
      say(decision === 'accept' ? 'Joined group' : 'Invitation declined');
    }
  }

  /** Block one person and reload, so their messages disappear at once. */
  async function block(userId: string) {
    await api('/blocks/' + userId, 'PUT');
    setBlocking('');
    await refresh();
  }

  const statusPart = (
    <>
      <Line text={busy ? 'Working…' : message || 'My groups'} />
      {removed !== '' && (
        <>
          <Line text={'You can no longer open ' + removed + '. It was deleted, or you are no longer a member.'} />
          <Button label="Dismiss" disabled={false} press={() => setRemoved('')} />
        </>
      )}
      {session && connection && <Line text={connection} />}
    </>
  );
  const invitationPart = (
    <>
      {refreshes > 0 && (
        <MyInvites
          Button={Button}
          Line={Line}
          version={refreshes}
          busy={busy}
          load={() => api('/invites/mine')}
          answer={(invite, decision) => void run(() => respondToMine(invite, decision))}
        />
      )}
      {refreshes > 0 && (
        <JoinApprovals
          Button={Button}
          Line={Line}
          version={refreshes}
          load={() => api('/join-approvals')}
          decide={(approvalId, decision) => api('/join-approvals/' + approvalId, 'POST', { decision })}
        />
      )}
    </>
  );
  const listPart = (
    <>
      {groups.map((group) =>
        GroupCard ? (
          <GroupCard
            key={group.id}
            name={group.name}
            memberCount={group.memberCount}
            status={group.status}
            disabled={busy}
            open={() => void run(() => refresh(group.id))}
          />
        ) : (
          <React.Fragment key={group.id}>
            {action(group.name + ' · ' + group.memberCount + ' · ' + group.status, () => refresh(group.id))}
          </React.Fragment>
        ),
      )}
    </>
  );
  const chatPart = (
    <>
      {Chat && session && active?.status === 'active' && (
        <Chat
          key={'chat/' + active.id}
          groupId={active.id}
          groupName={active.name}
          members={members}
          session={session}
          origin={origin}
          // Blocking someone reloads the circle, and must also hide their messages.
          version={updates + refreshes + chats}
        />
      )}
    </>
  );
  const eventPart = (
    <>
      {Events && session && active?.status === 'active' && (
        <Events
          key={'events/' + active.id}
          members={members}
          groupId={active.id}
          groupName={active.name}
          session={session}
          origin={origin}
          version={updates}
        />
      )}
    </>
  );
  const pollPart = (
    <>
      {Polls && session && active && (active.status === 'active' || openPoll?.groupId === active.id) && (
        <Polls
          key={'polls/' + active.id}
          groupId={active.id}
          groupName={active.name}
          session={session}
          origin={origin}
          version={updates}
          initialPollId={openPoll?.groupId === active.id ? openPoll.pollId : undefined}
          initialPollRequest={openPoll?.groupId === active.id ? openPoll.requestId : undefined}
          readOnly={active.status !== 'active'}
        />
      )}
    </>
  );
  const createPart = (
    <>
      <Field label="Group name" value={name} change={setName} />
      {action('Create group', async () => {
        const g = await api('', 'POST', { name });
        setName('');
        await refresh(g.id);
      })}
      <Roster
        Button={Button}
        Field={Field}
        Line={Line}
        webOrigin={webOrigin}
        create={(name, roster) => api('/roster', 'POST', { name, roster })}
        selected={groupId => refresh(groupId)}
      />
    </>
  );
  const callPart = active && (
    <>
          {/* Keyed by group, so switching circles closes the old call's media. */}
          {Calls && session && active.status === 'active' && (
            <Calls
              key={'calls/' + id}
              groupId={id}
              members={members}
              version={updates}
              session={session}
              origin={origin}
              activityChanged={callActivityChanged}
            />
          )}
    </>
  );
  const moneyPart = active && (
    <>
          {Expenses && session && active.status === 'active' && (
            <Expenses
              key={'expenses/' + id}
              groupId={id}
              members={members}
              session={session}
              version={updates}
              {...{ origin, Button, Field, Line }}
            />
          )}
    </>
  );
  const mapPart = active && (
    <>
          {active.status === 'active' && (
            <Location
              key={'location/' + id}
              {...{ id, account, members, MapView, Line, Button, session, locationOrigin, locationBridge, openUrl }}
              arrivalAlerts={arrivalAlerts}
              liveMode={Boolean(session && feed)}
              liveSnapshot={liveSnapshot}
            />
          )}
    </>
  );
  const memberPart = active && (
    <>
          <Line text={active.name + ' · Members'} />
          {membershipConfirmation}
          {members.map((m) => {
            const person = memberName(members, m.userId);
            const self = session?.identity?.userId === m.userId;

            return (
              <React.Fragment key={m.userId}>
                <Line text={(self ? 'You' : person) + ' · ' + m.role + (blocked.includes(m.userId) ? ' · blocked' : '')} />
                {session && !self && blocked.includes(m.userId) && action('Unblock ' + person, async () => {
                  await api('/blocks/' + m.userId, 'DELETE');
                  await refresh();
                  say(person + ' is unblocked.');
                })}
                {session && !self && !blocked.includes(m.userId) && blocking !== m.userId && (
                  <Button label={'Block ' + person} disabled={busy} press={() => setBlocking(m.userId)} />
                )}
                {blocking === m.userId && !blocked.includes(m.userId) && (
                  <>
                    <Line text={'Block ' + person + '?'} />
                    {blockConsequences.map(text => <Line key={text} text={text} />)}
                    <Line text="They are not told. You can unblock them at any time." />
                    {action('Yes, block ' + person, async () => {
                      await block(m.userId);
                      say(person + ' is blocked.');
                    })}
                    <Button label="Cancel" disabled={busy} press={() => setBlocking('')} />
                  </>
                )}
                {owner && m.role === 'member' && (
                  <>
                    <Button label={'Transfer ownership to ' + person} disabled={busy}
                      press={() => setConfirmation({ kind: 'transfer', groupId: id, userId: m.userId, person })} />
                    <Button label={'Remove ' + person} disabled={busy}
                      press={() => setConfirmation({ kind: 'remove', groupId: id, userId: m.userId, person })} />
                  </>
                )}
              </React.Fragment>
            );
          })}
          {session && reportOrigin !== undefined && (
            <Report
              key={'report/' + id}
              {...{ Button, Field, Line, session, members }}
              origin={reportOrigin}
              circle={active}
              blocked={blocked}
              block={block}
            />
          )}
          {owner && session && (
            <CircleOwner
              key={'owner/' + id}
              {...{ api, Button, Field, Line, webOrigin }}
              groupId={id}
              school={active.school}
              version={refreshes + updates}
              changed={next => refresh(next)}
            />
          )}
          {owner ? (
            <>
              <Field
                label={
                  session
                    ? 'Email or phone with country code (blank for link)'
                    : 'Email or phone (blank for link)'
                }
                value={contact}
                change={value => {
                  setContact(value);
                  setInviteShare(undefined);
                }}
              />
              {action('Create invitation', async () => {
                setInviting(true);
                setInviteShare(undefined);

                if (!session) {
                  const target = contact.trim();

                  const invite = await api(
                    '/' + id + '/invites',
                    'POST',
                    !target
                      ? { channel: 'link' }
                      : target.includes('@')
                        ? { channel: 'email', email: target }
                        : { channel: 'phone', phone: target },
                  );

                  const demoLink = inviteLink(invite.link, webOrigin);
                  setToken(demoLink);
                  setCreated({ groupId: id, link: demoLink });
                  say(
                    'Copy the invitation below before switching users. ' +
                      (target.includes('@') ? inviteEmailNote(target, invite.emailStatus) : 'No message sent.'),
                  );
                  return;
                }

                const target = inviteTarget(contact);

                // Members have no verified phone number, so the server could not match one.
                // Anyone holding that link can use it until it expires.
                const payload =
                  target.channel === 'email' ? target : { channel: 'link' as const };

                const invite = await api('/' + id + '/invites', 'POST', payload);
                const link = inviteLink(invite.link, webOrigin);

                setToken(link);
                setCreated({ groupId: id, link });

                if (target.channel === 'link') {
                  say('Copy the invitation below before switching users. No message sent.');
                  return;
                }

                setInviteShare({
                  groupId: id,
                  links: inviteShares(target, link, active.name),
                });

                say(
                  target.channel === 'email'
                    ? 'Invitation ready. ' +
                        inviteEmailNote(target.email, invite.emailStatus) +
                        ' You can also share it with an app below.'
                    : 'Invitation ready. Choose an app below to send it. CircleUp sends nothing itself.',
                );
              })}
              {Layout && inviting && <Line text={busy ? 'Working…' : message} />}
              {/* The join field is on another panel in a layout, so repeat the new link here. */}
              {Layout && created?.groupId === id && (
                <Field label="Invitation link or token" value={created.link} change={() => {}} />
              )}
              {openUrl &&
                inviteShare?.groupId === id &&
                inviteShare.links.map(share => (
                  <Button
                    key={share.label}
                    label={share.label}
                    press={() => openUrl(share.url)}
                    disabled={busy}
                  />
                ))}
            </>
          ) : (
            <Button label="Leave group" disabled={busy}
              press={() => setConfirmation({ kind: 'leave', groupId: id })} />
          )}
    </>
  );
  const joinPart = (
    <>
      <Field label="Invitation link or token" value={token} change={setToken} />
      {token && circleLink && (
        <>
          {action('Preview circle link', showPreview(async () => {
            const found = await api('/join-link/preview', 'POST', undefined, token);
            return found.groupName + (found.needsApproval ? ' · the owner approves new people' : '');
          }))}
          {action('Join circle', join)}
        </>
      )}
      {token && !circleLink && (
        <>
          {action('Preview invitation', showPreview(async () =>
            'Invitation to ' + (await api('/invites/preview', 'GET', undefined, token)).groupName,
          ))}
          {action('Accept', respond('accept'))}
          {action('Decline', respond('decline'))}
        </>
      )}
      {/* Stays mounted while a link is typed: screen readers announce changes, not new live regions. */}
      {token && <Line text={preview?.token === token ? preview.text : ''} />}
    </>
  );
  const refreshPart = action('Refresh', () => refresh());

  // An invitation link opens on an existing member's circle, where the join panel is hidden.
  const fromLink = Boolean(initial && token);

  if (Layout) {
    return <Layout session={session}
      groups={groups}
      active={active}
      availability={availability}
      callActive={callActive}
      people={members.map(member => ({
        userId: member.userId,
        name: memberName(members, member.userId),
        role: member.role,
        self: session?.identity?.userId === member.userId,
      }))}
      busy={busy}
      loaded={refreshes > 0}
      open={groupId => void run(() => refresh(groupId))}
      status={<>{statusPart}{refreshPart}</>}
      invitations={<>{fromLink && joinPart}{invitationPart}</>}
      create={createPart}
      join={fromLink ? null : joinPart}
      chat={chatPart}
      events={eventPart}
      polls={pollPart}
      calls={callPart}
      money={moneyPart}
      map={mapPart}
      members={memberPart}
    />;
  }

  return (
    <>
      {statusPart}
      {invitationPart}
      {listPart}
      {chatPart}
      {eventPart}
      {pollPart}
      {createPart}
      {callPart}
      {moneyPart}
      {mapPart}
      {memberPart}
      {joinPart}
      {refreshPart}
    </>
  );
}
