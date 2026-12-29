import React, { useState, type ComponentType } from 'react';
import { rosterEmails } from './roster';
import { inviteLink } from './invite-link';
import { inviteEmailNote, type InviteEmailStatus } from './invite-share';

/** The new circle plus one private invitation link per email. */
type Created = {
  group: { id: string; name: string };
  invitations: { email: string; link: string; emailStatus?: InviteEmailStatus }[];
};

/** Controls and actions the roster form needs from the circles screen. */
type Props = {
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Field: ComponentType<{
    label: string;
    value: string;
    change: (value: string) => void;
    multiline?: boolean;
  }>;
  Line: ComponentType<{ text: string }>;
  webOrigin?: string;
  create: (name: string, roster: string) => Promise<Created>;
  selected: (id: string) => Promise<void>;
};

/** Count the addresses that are ready while the teacher is still typing. */
export function readyNote(text: string): string {
  try {
    const count = rosterEmails(text).length;
    return count + (count === 1 ? ' student ready' : ' students ready');
  } catch {
    return '';
  }
}

/** Preview explicit recipients before issuing recipient-bound invitations. */
export function Roster({ Button, Field, Line, webOrigin, create, selected }: Props) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<string[]>([]);
  const [created, setCreated] = useState<Created>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  /** Create the circle and its invitations from the previewed list. */
  async function submit() {
    if (!name.trim() || !preview.length) return;
    setBusy(true);
    setMessage('');

    try {
      const result = await create(name.trim(), preview.join(','));
      // Retain returned links even if refreshing the main group list fails.
      setCreated(result);
      await selected(result.group.id);
    } catch (error) {
      setMessage(
        (error instanceof Error ? error.message : 'Request failed') +
          ' Check your group list before retrying if the connection was interrupted.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Line text="Create group from roster" />
      <Line text="Email invitations only. Members must accept and meet the existing joining-age policy. After you confirm, you see a link and whether an email will be sent for each person." />
      {message && <Line text={message} />}
      {created ? (
        <>
          <Line
            text={
              'Created ' + created.group.name + '. You can share each link privately with its listed recipient.'
            }
          />
          {created.invitations.map(invite => (
            <Line
              key={invite.email}
              text={
                invite.email + ' — ' + inviteLink(invite.link, webOrigin) + ' — ' +
                inviteEmailNote(invite.email, invite.emailStatus)
              }
            />
          ))}
        </>
      ) : (
        <>
          <Field label="Roster title" value={name} change={setName} />
          <Field
            label="Roster emails (comma separated)"
            multiline
            value={text}
            change={value => {
              setText(value);
              setPreview([]);
              setMessage('');
            }}
          />
          <Line text={readyNote(text) || 'Paste a list of emails, one on each line.'} />
          <Button
            label="Preview roster"
            disabled={busy}
            press={() => {
              try {
                setPreview(rosterEmails(text));
                setMessage('');
              } catch (error) {
                setPreview([]);
                setMessage(error instanceof Error ? error.message : 'Invalid roster');
              }
            }}
          />
          {preview.length > 0 && (
            <>
              <Line text={preview.length + ' invitations: ' + preview.join(', ')} />
              <Button
                label="Confirm roster group"
                disabled={busy || !name.trim()}
                press={() => {
                  void submit();
                }}
              />
            </>
          )}
        </>
      )}
    </>
  );
}
