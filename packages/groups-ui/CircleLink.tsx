import React, { useEffect, useState } from 'react';
import { inviteLink } from './invite-link';
import type { SignInControls } from '../member-ui/SignIn';

interface LinkState {
  needsApproval: boolean;
  useCount: number;
  expiresAt: string;
}

interface JoinRequest {
  id: string;
  displayName: string;
}

/** Owner tools: one shared link, the people waiting on it, and renaming or deleting the circle. */
export function CircleOwner({
  api,
  groupId,
  school,
  webOrigin,
  version,
  changed,
  Button,
  Field,
  Line,
  onDeleteRequested,
  view = 'all',
}: Pick<SignInControls, 'Button' | 'Field' | 'Line'> & {
  /** The circles screen's Groups request helper. */
  api(path: string, method?: string, body?: object): Promise<unknown>;
  groupId: string;
  /** School classes join by email invitation only. */
  school?: boolean;
  webOrigin?: string;
  /** Changes when the circles screen refreshes, so the lists reload with it. */
  version: number;
  /** Reload the circles after a change; an empty id closes the open one. */
  changed(groupId: string): Promise<void>;
  onDeleteRequested?(): void;
  view?: 'all' | 'settings' | 'requests';
}) {
  const base = '/' + groupId;
  const [state, setState] = useState<LinkState | null>(null);
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);

  /** Read the link and the waiting people. */
  async function load() {
    const [current, waiting] = await Promise.all([
      api(base + '/join-link'),
      api(base + '/join-requests'),
    ]);

    setState((current as { link: LinkState | null }).link);
    setRequests((waiting as { items: JoinRequest[] }).items);
  }

  useEffect(() => {
    if (!school) void load().catch(() => say('The circle link could not be loaded. Refresh to try again.'));
  }, [version]);

  /** A button that runs one action and shows why it failed. */
  const action = (label: string, fn: () => Promise<void>) => (
    <Button
      key={label}
      label={label}
      disabled={busy}
      press={() => {
        setBusy(true);
        say('');
        fn()
          .catch(error => say(error instanceof Error ? error.message : 'Could not save the change.'))
          .finally(() => setBusy(false));
      }}
    />
  );

  /** Make a new link; any older one stops working. */
  const create = async (needsApproval: boolean) => {
    const made = (await api(base + '/join-link', 'POST', { needsApproval })) as { link: string };
    setLink(inviteLink(made.link, webOrigin));
    await load();
    say('Copy the circle link now. It is shown only once.');
  };

  const linkControls = <>
    <Line text={state
      ? `Circle link is on · used ${state.useCount} times · ` +
        (state.needsApproval ? 'you approve each person' : 'no approval needed') +
        ` · ends ${new Date(state.expiresAt).toLocaleDateString()}`
      : 'No circle link. One link can be shared with everyone for 7 days.'} />
    {link && <Field label="Circle link" value={link} change={() => {}} />}
    {action(state ? 'Replace circle link' : 'Create circle link', () => create(true))}
    {action('Create link without approval', () => create(false))}
    {state && action('Turn off circle link', async () => {
      await api(base + '/join-link', 'DELETE');
      setLink('');
      await load();
    })}
  </>;

  const requestControls = <>
    {!requests.length && <Line text="Nobody is waiting to join." />}
    {requests.map(person => <React.Fragment key={person.id}>
      <Line text={person.displayName + ' wants to join'} />
      {(['approve', 'reject'] as const).map(decision =>
        action((decision === 'approve' ? 'Approve ' : 'Reject ') + person.displayName, async () => {
          await api(base + '/join-requests/' + person.id, 'POST', { decision });
          await load();
          await changed(groupId);
        }),
      )}
    </React.Fragment>)}
  </>;

  const settingsControls = <>
    <Field label="New circle name" value={name} change={setName} />
    {name.trim() && action('Rename circle', async () => {
      await api(base, 'PATCH', { name });
      setName('');
      await changed(groupId);
    })}
    {deleting ? <>
      <Line text="Delete this circle for everyone? Only an administrator can bring it back." />
      {action('Confirm delete circle', async () => {
        await api(base, 'DELETE');
        await changed('');
      })}
      {action('Keep circle', async () => setDeleting(false))}
    </> : onDeleteRequested
      ? <Button label="Delete circle" disabled={busy} press={onDeleteRequested} />
      : action('Delete circle', async () => setDeleting(true))}
  </>;

  return <>
    {message && <Line text={message} />}
    {!school && view !== 'requests' && linkControls}
    {!school && view !== 'settings' && requestControls}
    {view !== 'requests' && settingsControls}
  </>;
}
