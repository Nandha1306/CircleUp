import { createRoot } from 'react-dom/client';
import { Shell } from '../../packages/browser/Shell';
import { Editor, Audit } from './features/policies/Editor';
import { Teachers } from './features/teachers/Teachers';
import { Users } from './features/users/Users';

// The admin web app: one policy editor per service, teacher accounts, user access and the audit log.
createRoot(document.getElementById('root')!).render(
  <Shell
    admin
    pages={{
      Identity: <Editor key="identity" domain="identity" />,
      Users: <Users />,
      Teachers: <Teachers />,
      Groups: <Editor key="groups" domain="groups" />,
      Media: <Editor key="media" domain="media" />,
      Location: <Editor key="location" domain="location" />,
      Expenses: <Editor key="expenses" domain="expenses" />,
      ...(import.meta.env.MODE !== 'desktop-local' && { Audit: <Audit /> }),
    }}
  />,
);
