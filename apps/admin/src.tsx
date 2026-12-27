import { createRoot } from 'react-dom/client';
import { Shell } from '../../packages/browser/Shell';
import { Dashboard } from './features/dashboard/Dashboard';
import { Editor, Audit } from './features/policies/Editor';
import { Teachers } from './features/teachers/Teachers';
import { Users } from './features/users/Users';
import { Reports } from './features/reports/Reports';
import { Places } from './features/places/Places';
import { Organizations } from './features/organizations/Organizations';
import { Groups } from './features/groups/Groups';

// The admin web app: totals, one policy editor per service, teacher accounts, user access and group moderation.
createRoot(document.getElementById('root')!).render(
  <Shell
    admin
    pages={{
      Dashboard: <Dashboard />,
      Identity: <Editor key="identity" domain="identity" />,
      Users: <Users />,
      Teachers: <Teachers />,
      Groups: <Editor key="groups" domain="groups" />,
      'Group Moderation': <Groups />,
      Reports: <Reports />,
      Places: <Places />,
      Organizations: <Organizations />,
      Media: <Editor key="media" domain="media" />,
      Location: <Editor key="location" domain="location" />,
      Expenses: <Editor key="expenses" domain="expenses" />,
      Events: <Editor key="events" domain="events" />,
      Calls: <Editor key="calls" domain="calls" />,
      Audit: <Audit />,
    }}
  />,
);
