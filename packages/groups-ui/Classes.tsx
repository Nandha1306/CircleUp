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
  renderSplit,
}: {
  origin: string;
  session: MemberSessionAccess;
  webOrigin?: string;
  Button: ComponentType<{ label: string; press: () => void; disabled: boolean }>;
  Line: ComponentType<{ text: string }>;
  /** Hide the screen completely when embedded below another view for non-teachers. */
  embedded?: boolean;
  renderSplit?: (groupId: string) => ReactNode;
}) {
  const api = useMemo(() => createClassesApi({ origin, session }), [origin, session]);
  const [classes, setClasses] = useState<SchoolClass[]>();
  const [notTeacher, setNotTeacher] = useState(false);
  const [message, say] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  // Keep generated links across the reload that follows creating a new invitation.
  const [links, setLinks] = useState<Record<string, string>>({});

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
      {classes?.length === 0 && (
        <Line text="No classes yet. Create one with Create group from roster." />
      )}
      {classes?.map(schoolClass => {
        const joinedCount = schoolClass.students.filter(
          student => student.status === 'joined',
        ).length;

        return (
          <React.Fragment key={schoolClass.id}>
            <Line
              text={`${schoolClass.name} · Joined ${joinedCount} of ${schoolClass.students.length}`}
            />
            {renderSplit?.(schoolClass.id)}
            {schoolClass.students.map(student => {
              const key = `${schoolClass.id}:${student.email}`;
              const generatedLink = links[key];

              return (
                <React.Fragment key={student.email}>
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
                </React.Fragment>
              );
            })}
          </React.Fragment>
        );
      })}
      <Button disabled={busy} label="Refresh classes" press={refresh} />
    </>
  );
}
