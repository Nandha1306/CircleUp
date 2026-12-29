import { useEffect, useMemo, useState } from 'react';
import { memberAccessToken, api, feedback } from '../../../packages/browser/api';
import { createMediaClient } from '../../../packages/media-client';
import { readMemberIdentity } from '../../../packages/member-ui/session';
import { Album } from './Album';
import '../style.css';

type Group = { id: string; name: string; ownerId: string };
type GroupPage = { items: Group[]; nextCursor?: string };

/** Member page for choosing one of your groups and opening its album. */
export function MemberAlbums({ groupId }: { groupId?: string } = {}) {
  const client = useMemo(() => {
    const origin = window.location.origin;

    return createMediaClient('/v1', memberAccessToken, fetch, undefined, {
      platform: 'web',
      origin,
      socketUrl: origin.replace(/^http/, 'ws') + '/v1/realtime/socket',
    });
  }, []);

  // Only the group owner can manage folders, so the signed-in user's id is needed.
  const [userId, setUserId] = useState<string>();

  useEffect(() => {
    let active = true;

    void memberAccessToken()
      .then(token => {
        if (active) setUserId(readMemberIdentity(token).userId);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  const [groups, setGroups] = useState<Group[]>([]);
  const [picked, select] = useState('');
  // Inside a circle the album is already chosen.
  const selected = groupId ?? picked;
  const [next, setNext] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, report] = useState('');

  useEffect(() => {
    let active = true;

    void api<GroupPage>('/groups')
      .then(page => {
        if (!active) return;
        setGroups(page.items);
        setNext(page.nextCursor);
      })
      .catch(error => {
        if (active) report(feedback(error));
      });

    return () => {
      active = false;
    };
  }, []);

  /** Load the next page of groups, skipping any that are already listed. */
  async function more() {
    if (!next || busy) return;
    setBusy(true);

    try {
      const page = await api<GroupPage>('/groups?cursor=' + encodeURIComponent(next));

      setGroups(current => [
        ...new Map([...current, ...page.items].map(group => [group.id, group])).values(),
      ]);

      setNext(page.nextCursor);
      report('');
    } catch (error) {
      report(feedback(error));
    } finally {
      setBusy(false);
    }
  }

  return <div className="media-albums">
    {!groupId && <label>
      Choose group
      <select value={selected} onChange={event => select(event.target.value)}>
        <option value="">Select a group</option>
        {groups.map(group => <option key={group.id} value={group.id}>
          {group.name}
        </option>)}
      </select>
    </label>}
    {!groupId && next && <button disabled={busy} onClick={() => void more()}>
      More groups
    </button>}
    {error && <p role="alert">{error}</p>}
    {selected && <Album
      key={selected}
      client={client}
      group={selected}
      canManage={Boolean(userId && groups.find(g => g.id === selected)?.ownerId === userId)}
    />}
  </div>;
}
