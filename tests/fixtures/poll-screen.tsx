import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GroupPolls } from '../../apps/web/features/GroupPolls';

// Synthetic identity and refresh signal for browser component tests only.
function Fixture() {
  const [version, setVersion] = useState(0);
  const [user, setUser] = useState('one');
  const credentialStatus = useRef<number | undefined>(undefined);
  function setCredentialStatus(status?: number) {
    credentialStatus.current = status;
    setVersion(value => value + 1);
  }
  const session = React.useMemo(() => ({
    identity: { userId: user, sessionId: user, email: '', expiresAt: 0 },
    access: async () => {
      if (credentialStatus.current) {
        throw Object.assign(new Error('private fixture credential error'), { status: credentialStatus.current });
      }
      return 'fixture-' + user;
    },
  }), [user]);
  return <>
    <button onClick={() => setVersion(value => value + 1)}>Simulate live update</button>
    <button onClick={() => setUser(value => value === 'one' ? 'two' : 'one')}>Switch fixture account</button>
    <button onClick={() => setCredentialStatus(401)}>Fail fixture session 401</button>
    <button onClick={() => setCredentialStatus(403)}>Fail fixture session 403</button>
    <button onClick={() => setCredentialStatus()}>Restore fixture session</button>
    <GroupPolls groupId="fixture-group" groupName="Fixture circle" origin="" session={session} version={version} />
  </>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
