import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Album } from '../../apps/web/features/Album';
import { createMediaClient } from '../../packages/media-client';
import '../../apps/web/style.css';

const group = '00000000-0000-4000-8000-000000000003';
const client = createMediaClient('/v1', async () => 'fixture-album-member');

// Actual styled Album component; its HTTP responses and login are synthetic.
function Fixture() {
  const [alternate, setAlternate] = useState(false);
  return (
  <div className="media-albums"><main style={{ margin: '0 auto', width: '100%', maxWidth: 980, padding: 24, fontFamily: 'system-ui' }}>
    <button onClick={() => setAlternate(value => !value)}>Switch fixture album</button>
    <Album client={client} group={alternate ? '00000000-0000-4000-8000-000000000005' : group} />
  </main></div>
  );
}
createRoot(document.getElementById('root')!).render(<Fixture />);
