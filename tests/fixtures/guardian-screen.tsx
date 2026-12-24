import React, { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { MemberSignIn, type SignInControls } from '../../packages/member-ui/SignIn';
import { createGuardianApi, ParentLinking } from '../../packages/member-ui/guardians';
import type { MemberSession } from '../../packages/member-ui/session';

const controls: SignInControls = {
  Line: ({ text }) => <p>{text}</p>,
  Field: ({ label, value, change }) => <label>{label}<input value={value} onChange={event => change(event.target.value)} /></label>,
  Button: ({ label, press, disabled }) => <button disabled={disabled} onClick={press}>{label}</button>,
};
function Active({ session }: { session: MemberSession }) {
  const epoch = session.sessionEpoch;
  const api = useMemo(() => createGuardianApi({ origin: '', platform: 'web',
    access: signal => session.guardianAccess(signal), refresh: signal => session.refresh(signal),
    current: () => session.sessionEpoch === epoch && Boolean(session.identity), unauthorized: () => session.dispose(),
  }), [session, epoch]);
  return <section><h1>Member workspace</h1><ParentLinking {...controls} api={api} waiting={false} /></section>;
}
createRoot(document.getElementById('root')!).render(
  <MemberSignIn {...controls} origin="" platform="web">{session => <Active session={session} />}</MemberSignIn>,
);
