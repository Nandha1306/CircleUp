import React, { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import type { MemberSessionAccess } from '../member-ui/session';
import {
  ClassesApiError,
  createClassesApi,
  studentStatusText,
  type SchoolClass,
  type StudentStatus,
} from './classes-api';
import { inviteLink } from './invite-link';
import { inviteEmailNote } from './invite-share';
import { Roster, type RosterDraft } from './RosterForm';
import type { RosterCreated } from './roster';
import type { DetailPanelComponent } from '../member-ui/DetailPanel';
import type { SignInControls } from '../member-ui/SignIn';

const reinviteStatuses: StudentStatus[] = ['expired', 'declined', 'left'];
const notTeacherMessage =
  'Only teachers have classes. Ask an administrator to mark your account as a teacher.';

/** Teacher dashboard: each school class owned and each student's join status. */
export function Classes({
  origin,
  session,
  webOrigin,
  Button,
  Line,
  embedded = false,
  Card = React.Fragment,
  renderSplit,
  StudentRow = React.Fragment,
  Panel,
  Field,
}: {
  origin: string;
  session: MemberSessionAccess;
  webOrigin?: string;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Line: ComponentType<{ text: string }>;
  /** Hide the screen completely when embedded below another view for non-teachers. */
  embedded?: boolean;
  Card?: ComponentType<{ children?: ReactNode }>;
  renderSplit?: (groupId: string) => ReactNode;
  StudentRow?: ComponentType<{ children?: ReactNode }>;
  Panel?: DetailPanelComponent;
  Field?: SignInControls['Field'];
}) {
  const api = useMemo(() => createClassesApi({ origin, session }), [origin, session]);
  const [classes, setClasses] = useState<SchoolClass[]>();
  const [notTeacher, setNotTeacher] = useState(false);
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  // Keep generated links across the reload that follows creating a new invitation.
  const [links, setLinks] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [draft, setDraft] = useState<RosterDraft>({ name: '', text: '' });
  const [createdRosters, setCreatedRosters] = useState<RosterCreated[]>([]);

  // "current" stops a slow reply from updating a screen that has moved on.
  useEffect(() => {
    let current = true;

    api.list().then(
      items => {
        if (!current) return;
        setNotTeacher(false);
        setClasses(items);
      },
      error => {
        if (!current) return;

        if (error instanceof ClassesApiError && error.status === 403) {
          setNotTeacher(true);
          setClasses(undefined);
          say('');
          return;
        }

        say(error instanceof Error ? error.message : 'Classes could not be loaded.');
      },
    );

    return () => {
      current = false;
    };
  }, [api, version]);

  /** Clear status messages and links, then reload the classes from the server. */
  function refresh() {
    say('');
    setLinks({});
    setVersion(value => value + 1);
  }

  /** Issue a fresh invitation link for one student, then reload without clearing the link. */
  async function reinvite(groupId: string, email: string) {
    setBusy(true);
    say('');

    try {
      const invite = await api.reinvite(groupId, email);
      const key = `${groupId}:${email}`;
      const fullLink = inviteLink(invite.link, webOrigin);

      setLinks(previous => ({ ...previous, [key]: fullLink }));
      setVersion(value => value + 1);
      say('New invitation created. ' + inviteEmailNote(email, invite.emailStatus));
    } catch (error) {
      say(error instanceof Error ? error.message : `Could not invite ${email}.`);
    } finally {
      setBusy(false);
    }
  }

  if (embedded && !classes?.length) return null;
  if (notTeacher) return <Line text={notTeacherMessage} />;

  return (
    <>
      {message && <Line text={message} />}
      {!classes && !message && <Line text="Loading your classes…" />}
      {classes && Panel && Field && !embedded && <>
        <Button label="New class" disabled={creatingBusy} press={() => setCreating(true)} />
        {creating && <Panel title="New class" open onClose={() => { if (!creatingBusy) setCreating(false); }}>
          <Roster classMode Button={Button} Field={Field} Line={Line} webOrigin={webOrigin}
            draft={draft} onDraftChange={setDraft} onBusyChange={setCreatingBusy}
            create={api.createRoster} selected={async () => { setVersion(value => value + 1); }}
            onCreated={result => {
              setCreatedRosters(previous => [...previous, result]);
              setDraft({ name: '', text: '' });
            }} />
        </Panel>}
        {createdRosters.map(result => <Card key={result.group.id}>
          <Line text={'Private invitations for ' + result.group.name} />
          {result.invitations.map(invite => <Line key={invite.email}
            text={invite.email + ' — ' + inviteLink(invite.link, webOrigin) + ' — ' + inviteEmailNote(invite.email, invite.emailStatus)} />)}
          <Button label={`Dismiss invitations for ${result.group.name}`} disabled={false}
            press={() => setCreatedRosters(previous => previous.filter(item => item.group.id !== result.group.id))} />
        </Card>)}
      </>}
      {classes?.length === 0 && (
        <Line text={Panel && Field && !embedded ? 'No classes yet.' : 'No classes yet. Create one with Create group from roster.'} />
      )}
      {classes?.map(schoolClass => {
        const joinedCount = schoolClass.students.filter(
          student => student.status === 'joined',
        ).length;
        const waitingCount = schoolClass.students.filter(student => student.status === 'waiting_for_parent').length;

        return (
          <Card key={schoolClass.id}>
            <Line
              text={`${schoolClass.name} · Joined ${joinedCount} of ${schoolClass.students.length}`}
            />
            <Line text={`${waitingCount} waiting for a parent`} />
            {renderSplit?.(schoolClass.id)}
            {schoolClass.students.map(student => {
              const key = `${schoolClass.id}:${student.email}`;
              const generatedLink = links[key];

              return (
                <StudentRow key={student.email}>
                  <Line
                    text={`${student.displayName || student.email} · ${studentStatusText(student.status)}`}
                  />
                  {reinviteStatuses.includes(student.status) && (
                    <Button
                      disabled={busy}
                      label={`New invitation for ${student.email}`}
                      press={() => void reinvite(schoolClass.id, student.email)}
                    />
                  )}
                  {generatedLink && (
                    <Line
                      text={`You can share this link privately with ${student.email}: ${generatedLink}`}
                    />
                  )}
                </StudentRow>
              );
            })}
          </Card>
        );
      })}
      <Button disabled={busy} label="Refresh classes" press={refresh} />
    </>
  );
}
