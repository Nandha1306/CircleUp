import React, { useEffect, useState, type ComponentType } from 'react';
import type { DetailPanelComponent } from '../member-ui/DetailPanel';

/** Joins waiting for this parent ("items") and this teen's own requests ("mine"). */
export interface JoinApprovalList {
  items: { id: string; groupName: string; memberCount: number; child: { displayName: string } }[];
  mine: { id: string; groupName: string; status: 'pending' | 'declined' }[];
}

/** Show a parent the joins to answer, and show a teen what still waits for the parent. */
export function JoinApprovals({
  load,
  decide,
  version,
  Button,
  Line,
  empty,
  Panel,
}: {
  load(): Promise<JoinApprovalList>;
  decide(id: string, decision: 'accept' | 'decline'): Promise<unknown>;
  /** Changes when the circles screen refreshes, so this list reloads with it. */
  version: number;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Line: ComponentType<{ text: string }>;
  /** Shown when nothing waits; pages that only show requests pass this. */
  empty?: string;
  Panel?: DetailPanelComponent;
}) {
  const [list, setList] = useState<JoinApprovalList>({ items: [], mine: [] });
  const [loaded, setLoaded] = useState(false);
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, select] = useState<string>();

  useEffect(() => {
    let current = true;

    load().then(
      result => {
        if (current) {
          setList(result);
          setLoaded(true);
          say('');
        }
      },
      () => {
        if (current) say('Join requests could not be loaded. Refresh to try again.');
      },
    );

    return () => {
      current = false;
    };
  }, [version]);

  /** Save the answer, then read the list again because the other parent may have answered. */
  async function answer(item: JoinApprovalList['items'][number], decision: 'accept' | 'decline') {
    setBusy(true);
    const names = `${item.child.displayName} · ${item.groupName}`;

    try {
      await decide(item.id, decision);
      say(names + (decision === 'accept' ? ' · Approved' : ' · Declined'));
      select(undefined);
    } catch (error) {
      say(error instanceof Error ? error.message : 'Could not save your answer');
    }

    try {
      setList(await load());
    } catch {
      setList(previous => ({ ...previous, items: previous.items.filter(other => other.id !== item.id) }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {message && <Line text={message} />}
      {empty && !message && !loaded && <Line text="Loading requests…" />}
      {empty && !message && loaded && !list.items.length && !list.mine.length && <Line text={empty} />}
      {list.items.map(item => {
        const actions = <>
          <Button disabled={busy} label={`Approve ${item.child.displayName} for ${item.groupName}`}
            press={() => void answer(item, 'accept')} />
          <Button disabled={busy} label={`Decline ${item.child.displayName} for ${item.groupName}`}
            press={() => void answer(item, 'decline')} />
        </>;
        return (
        <React.Fragment key={item.id}>
          <Line
            text={`${item.child.displayName} wants to join ${item.groupName} · Members: ${item.memberCount}`}
          />
          {Panel ? <>
            <Button disabled={busy} label={`Review ${item.child.displayName}’s request`} press={() => select(item.id)} />
            {selected === item.id && <Panel title="Review join request" open onClose={() => { if (!busy) select(undefined); }}>
              <Line text={`${item.child.displayName} wants to join ${item.groupName}. Members: ${item.memberCount}`} />
              {actions}
            </Panel>}
          </> : actions}
        </React.Fragment>
      );})}
      {list.mine.map(item => (
        <Line
          key={item.id}
          text={
            item.groupName +
            (item.status === 'pending'
              ? ' · Waiting for your parent to approve'
              : ' · Your parent declined')
          }
        />
      ))}
    </>
  );
}
