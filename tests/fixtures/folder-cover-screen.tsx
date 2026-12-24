import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Album } from '../../apps/web/features/Album';
import { createMediaClient } from '../../packages/media-client';
import '../../apps/web/style.css';

const client = createMediaClient('/v1', async () => 'fixture-folder-member');
const group = '00000000-0000-4000-8000-000000000003';

// Actual styled Album; authorization role and HTTP data are synthetic fixtures.
function Fixture() {
  const [owner, setOwner] = useState(true);
  return <div className="media-albums"><main style={{ margin: '0 auto', width: '100%', maxWidth: 1000, padding: 24, fontFamily: 'system-ui' }}>
    <button onClick={() => setOwner(value => !value)}>Switch fixture role</button>
    <Album key={String(owner)} client={client} group={group} canManage={owner} />
  </main></div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
