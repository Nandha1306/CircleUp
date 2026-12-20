import { createRoot } from 'react-dom/client';
import { Workspace } from '../../packages/browser/Workspace';

// Keep this entry point public only while it contains no administrative data.
createRoot(document.getElementById('root')!).render(
  <main className="cu-shell">
    <header><strong>CircleUp</strong> / Administration</header>
    <Workspace pages={{ Overview: <p>Policy access requires administrator verification.</p> }}/>
  </main>,
);
