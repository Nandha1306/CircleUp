import { Location } from '../location-ui/Location';
import type { MapProps } from '../location-ui/model';
import React, { useState, useEffect, type ComponentType } from 'react';
type Group = {
  id: string;
  name: string;
  status: string;
  memberCount: number;
  ownerId: string;
};
type Member = { userId: string; role: string };
type Controls = {
  MapView: ComponentType<MapProps>;
  origin: string;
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
};
export function Groups({
  MapView,
  origin,
  Button,
  Field,
  Line,
  initial = '',
}: Controls) {
  const [account, switchTo] = useState(1);
  return (
    <>
      <Line text={'Local demo · User ' + account} />
      <Line text={'user' + account + '@example.test · +1202555010' + account} />
      {[1, 2, 3]
        .filter((n) => n !== account)
        .map((n) => (
          <Button
            key={n}
            label={'Switch to user ' + n}
            press={() => switchTo(n)}
            disabled={false}
          />
        ))}
      <Panel
        key={account}
        {...{ account, MapView, origin, Button, Field, Line, initial }}
      />
    </>
  );
}
function Panel({
  account,
  MapView,
  origin,
  Button,
  Field,
  Line,
  initial,
}: Controls & { account: number }) {
  const [groups, setGroups] = useState<Group[]>([]),
    [members, setMembers] = useState<Member[]>([]);
  const [id, select] = useState(''),
    [name, setName] = useState(''),
    [contact, setContact] = useState(''),
    [token, setToken] = useState(initial ?? ''),
    [message, say] = useState(''),
    [busy, setBusy] = useState(false);
  const active = groups.find((g) => g.id === id);
  const owner = active?.ownerId.startsWith(String(account));
  async function api(
    path = '',
    method = 'GET',
    body?: object,
    invite?: string,
  ) {
    const res = await fetch(origin + '/v1/groups' + path, {
      method,
      headers: {
        Authorization: 'Bearer local-' + account,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(invite ? { 'Invite-Token': invite.split('#').pop()!.trim() } : {}),
        ...(method === 'GET'
          ? {}
          : { 'Idempotency-Key': account + '-' + Date.now() + '-groups' }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok)
      throw new Error(
        (
          {
            403: invite
              ? 'Check the invited email or phone and switch to the matching demo user. Joining also requires age eligibility.'
              : 'This action requires permission.',
            503: 'Service unavailable. Please try again shortly.',
            404: 'Group or invite unavailable.',
            409: 'Group full, invite used or ownership change required.',
          } as Record<number, string>
        )[res.status] ?? 'Check the details and try again.',
      );
    if (res.status !== 204) return res.json();
  }
  async function refresh(next = id) {
    const list: Group[] = (await api()).items;
    setGroups(list);
    const current = list.find((g) => g.id === next);
    setMembers(current ? (await api('/' + next + '/members')).items : []);
    select(current ? next : '');
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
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
    void run(() => refresh());
  }, []);
  const action = (label: string, fn: () => Promise<void>) => (
    <Button disabled={busy} label={label} press={() => void run(fn)} />
  );
  const respond = (decision: string) => async () => {
    await api('/invites/response', 'POST', { decision }, token);
    setToken('');
    await refresh();
    say(decision === 'accept' ? 'Joined group' : 'Invitation declined');
  };
  return (
    <>
      <Line text={busy ? 'Working…' : message || 'My groups'} />
      {groups.map((g) => (
        <React.Fragment key={g.id}>
          {action(g.name + ' · ' + g.memberCount + ' · ' + g.status, () =>
            refresh(g.id),
          )}
        </React.Fragment>
      ))}
      <Field label="Group name" value={name} change={setName} />
      {action('Create group', async () => {
        const g = await api('', 'POST', { name });
        setName('');
        await refresh(g.id);
      })}
      {active && (
        <>
          {active.status === 'active' && (
            <Location key={id} {...{ id, account, MapView, Line, Button }} />
          )}
          <Line text={active.name + ' · Members'} />
          {members.map((m) => (
            <React.Fragment key={m.userId}>
              <Line text={'User ' + m.userId[0] + ' · ' + m.role} />
              {owner && m.role === 'member' && (
                <>
                  {action(
                    'Transfer ownership to user ' + m.userId[0],
                    async () => {
                      await api('/' + id + '/owner', 'PUT', {
                        newOwnerId: m.userId,
                      });
                      await refresh();
                    },
                  )}
                  {action('Remove user ' + m.userId[0], async () => {
                    await api('/' + id + '/members/' + m.userId, 'DELETE');
                    await refresh();
                  })}
                </>
              )}
            </React.Fragment>
          ))}
          {owner ? (
            <>
              <Field
                label="Email or phone (blank for link)"
                value={contact}
                change={setContact}
              />
              {action('Create invitation', async () => {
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
                setToken(invite.link);
                say(
                  'Copy the invitation below before switching users. No message sent.',
                );
              })}
            </>
          ) : (
            action('Leave group', async () => {
              await api('/' + id + '/membership', 'DELETE');
              await refresh('');
            })
          )}
        </>
      )}
      <Field label="Invitation link or token" value={token} change={setToken} />
      {token && (
        <>
          {action('Preview invitation', async () =>
            say(
              'Invitation to ' +
                (await api('/invites/preview', 'GET', undefined, token))
                  .groupName,
            ),
          )}
          {action('Accept', respond('accept'))}
          {action('Decline', respond('decline'))}
        </>
      )}
      {action('Refresh', () => refresh())}
    </>
  );
}
