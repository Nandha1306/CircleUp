import { createRoot } from 'react-dom/client';
import { Shell } from '../../packages/browser/Shell';
import { Editor, Audit } from './features/policies/Editor';

// The admin web app: one policy editor per service, plus the audit log.
createRoot(document.getElementById('root')!).render(
  <Shell
    admin
    pages={{
      Identity: <Editor key="identity" domain="identity" />,
      Groups: <Editor key="groups" domain="groups" />,
      Media: <Editor key="media" domain="media" />,
      Location: <Editor key="location" domain="location" />,
      Expenses: <Editor key="expenses" domain="expenses" />,
      ...(import.meta.env.MODE !== 'desktop-local' && { Audit: <Audit /> }),
    }}
  />,
);
