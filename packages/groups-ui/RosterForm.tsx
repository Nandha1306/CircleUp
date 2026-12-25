import React, { useState, type ComponentType } from 'react';
import { rosterEmails } from './roster';
import { inviteLink } from './invite-link';

/** The new circle plus one private invitation link per email. */
type Created = {
  group: { id: string; name: string };
  invitations: { email: string; link: string }[];
};

/** Controls and actions the roster form needs from the circles screen. */
type Props = {
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Field: ComponentType<{ label: string; value: string; change: (value: string) => void }>;
  Line: ComponentType<{ text: string }>;
  webOrigin?: string;
  create: (name: string, roster: string) => Promise<Created>;
  selected: (id: string) => Promise<void>;
};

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
      <Line text="Email invitations only. Members must accept and meet the existing joining-age policy. No email is sent." />
      {message && <Line text={message} />}
      {created ? (
        <>
          <Line
            text={
              'Created ' + created.group.name + '. Share each link privately with its listed recipient.'
            }
          />
          {created.invitations.map(invite => (
            <Line key={invite.email} text={invite.email + ' — ' + inviteLink(invite.link, webOrigin)} />
          ))}
        </>
      ) : (
        <>
          <Field label="Roster title" value={name} change={setName} />
          <Field
            label="Roster emails (comma separated)"
            value={text}
            change={value => {
              setText(value);
              setPreview([]);
              setMessage('');
            }}
          />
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
