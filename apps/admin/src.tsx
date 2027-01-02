import { createRoot } from 'react-dom/client';
import { Shell } from '../../packages/browser/Shell';
import { Dashboard } from './features/dashboard/Dashboard';
import { Audit } from './features/policies/Editor';
import { RuleHistory } from './features/policies/RuleHistory';
import { Rules } from './features/policies/Rules';
import { Teachers } from './features/teachers/Teachers';
import { Users } from './features/users/Users';
import { Reports } from './features/reports/Reports';
import { Places } from './features/places/Places';
import { Organizations } from './features/organizations/Organizations';
import { Regions } from './features/regions/Regions';
import { Groups } from './features/groups/Groups';
import './theme.css';

// The admin web app: one rules page, reports, users and groups, then the supporting pages.
createRoot(document.getElementById('root')!).render(
  <Shell
    admin
    labels={{ Dashboard: 'Overview' }}
    pages={{
      Dashboard: <Dashboard />,
      Rules: <Rules />,
      'Rule history': <RuleHistory />,
      Reports: <Reports />,
      Users: <Users />,
      Groups: <Groups />,
      Teachers: <Teachers />,
      Places: <Places />,
      Organizations: <Organizations />,
      Regions: <Regions />,
      'Audit history': <Audit />,
    }}
  />,
);
