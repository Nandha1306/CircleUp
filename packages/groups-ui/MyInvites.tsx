import React, { useEffect, useState, type ComponentType } from 'react';

/** One open invitation sent to the signed-in member's own email address. */
export interface MyInvite {
  id: string;
  groupName: string;
}

export interface InvitationCardProps {
  invite: MyInvite;
  busy: boolean;
  accept(): void;
  decline(): void;
}

/** "Invitations for you": answer an email invitation without its private link. */
export function MyInvites({
  load,
  answer,
  version,
  busy,
  Button,
  Line,
  Card,
}: {
  load(): Promise<{ items: MyInvite[] }>;
  answer(invite: MyInvite, decision: 'accept' | 'decline'): void;
  /** Changes when the circles screen refreshes, so this list reloads with it. */
  version: number;
  busy: boolean;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Line: ComponentType<{ text: string }>;
  Card?: ComponentType<InvitationCardProps>;
}) {
  const [invites, setInvites] = useState<MyInvite[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;

    load().then(
      result => {
        if (!current) return;
        setInvites(result.items);
        setFailed(false);
      },
      () => {
        if (current) setFailed(true);
      },
    );

    return () => {
      current = false;
    };
  }, [version]);

  return (
    <>
      {failed && <Line text="Your invitations could not be loaded. Refresh to try again." />}
      {invites.length > 0 && <Line text="Invitations for you" />}
      {invites.map(invite => Card ? <Card key={invite.id} invite={invite} busy={busy}
        accept={() => answer(invite, 'accept')} decline={() => answer(invite, 'decline')} /> : (
        <React.Fragment key={invite.id}>
          <Line text={`You are invited to ${invite.groupName}`} />
          <Button
            disabled={busy}
            label={`Accept invitation to ${invite.groupName}`}
            press={() => answer(invite, 'accept')}
          />
          <Button
            disabled={busy}
            label={`Decline invitation to ${invite.groupName}`}
            press={() => answer(invite, 'decline')}
          />
        </React.Fragment>
      ))}
    </>
  );
}
