import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GroupChat } from '../../apps/web/features/GroupChat';

// Created once: a new object on each render would make the chat start loading again.
const session = { access: async () => 'member-token' };

/** The web chat in a panel that starts hidden, like a circle tab that is not selected. */
function Screen() {
  const [shown, show] = useState(false);

  return <>
    <button onClick={() => show(value => !value)}>Toggle chat tab</button>
    <div hidden={!shown}>
      <GroupChat origin="" groupId="g" groupName="College Friends" session={session} members={[]} version={1} />
    </div>
  </>;
}

createRoot(document.getElementById('root')!).render(<Screen />);
