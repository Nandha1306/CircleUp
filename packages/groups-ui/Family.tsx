import React, { useEffect, useMemo, useState, type ComponentType } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import { createFamilyApi, type ChildCircle, type FamilyChild } from './family-api';
import { JoinApprovals } from './JoinApprovals';

/** Parent dashboard: join requests, each linked teen and the circles they are in. */
export function Family({
  origin,
  session,
  Button,
  Line,
  embedded = false,
}: {
  origin: string;
  session: MemberSessionAccess;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Line: ComponentType<{ text: string }>;
  /** Below the circles screen, which already lists the requests; stay silent without teens. */
  embedded?: boolean;
}) {
  const api = useMemo(() => createFamilyApi({ origin, session }), [origin, session]);
  const [children, setChildren] = useState<FamilyChild[]>();
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  // The removal waiting for a second press, written as child id + circle id.
  const [confirming, confirm] = useState('');

  // "current" stops a slow reply from updating a screen that has moved on.
  useEffect(() => {
    let current = true;

    api.children().then(
      items => {
        if (current) setChildren(items);
      },
      error => {
        if (current) say(error instanceof Error ? error.message : 'Family could not be loaded.');
      },
    );

    return () => {
      current = false;
    };
  }, [api, version]);

  /** Clear the message and confirmation, then load the teens again. */
  function refresh() {
    say('');
    confirm('');
    setVersion(value => value + 1);
  }

  /** Take the teen out of one circle, then show the list the server now has. */
  async function remove(child: FamilyChild, circle: ChildCircle) {
    setBusy(true);

    try {
      await api.remove(child.id, circle.id);
      refresh();
      say(`${child.displayName} was removed from ${circle.name}.`);
    } catch (error) {
      confirm('');
      say(error instanceof Error ? error.message : `${child.displayName} could not be removed.`);
    } finally {
      setBusy(false);
    }
  }

  if (embedded && !children?.length) return null;

  return (
    <>
      {message && <Line text={message} />}
      {!embedded && (
        <JoinApprovals
          Button={Button}
          Line={Line}
          version={version}
          load={api.approvals}
          decide={async (id, decision) => {
            await api.decide(id, decision);
            setVersion(value => value + 1);
          }}
        />
      )}
      {!children && !message && <Line text="Loading your family…" />}
      {children?.length === 0 && <Line text="No teens are linked to your account yet." />}
      {children?.map(child => (
        <React.Fragment key={child.id}>
          <Line text={child.displayName + (child.groups.length ? '' : ' · Not in any circle')} />
          {child.groups.map(circle => {
            const key = child.id + circle.id;

            return (
              <React.Fragment key={circle.id}>
                <Line
                  text={
                    `${circle.name} · Members: ${circle.memberCount}` +
                    (circle.role === 'owner' ? ` · ${child.displayName} owns this circle` : '')
                  }
                />
                {circle.role === 'member' && confirming !== key && (
                  <Button
                    disabled={busy}
                    label={`Remove ${child.displayName} from ${circle.name}`}
                    press={() => confirm(key)}
                  />
                )}
                {confirming === key && (
                  <>
                    <Line
                      text={`${child.displayName} will lose access to ${circle.name}. Joining again needs a new invitation and your approval.`}
                    />
                    <Button disabled={busy} label="Yes, remove" press={() => void remove(child, circle)} />
                    <Button disabled={busy} label="Keep" press={() => confirm('')} />
                  </>
                )}
              </React.Fragment>
            );
          })}
        </React.Fragment>
      ))}
      <Button disabled={busy} label="Refresh family" press={refresh} />
    </>
  );
}
