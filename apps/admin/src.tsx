import { createRoot } from 'react-dom/client';
import { Shell } from '../../packages/browser/Shell';

createRoot(document.getElementById('root')!).render(
  <Shell admin pages={{ Overview: <p>Administrator workspace</p> }}/>,
);
