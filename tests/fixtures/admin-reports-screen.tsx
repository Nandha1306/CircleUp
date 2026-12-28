import React from 'react';
import { createRoot } from 'react-dom/client';
import { Reports } from '../../apps/admin/features/reports/Reports';
import { setSession } from '../../packages/browser/api';

// A signed-in admin; the browser test answers every request itself.
setSession({ accessToken: 'test-admin-token', tokenType: 'Bearer', expiresIn: 600 });
createRoot(document.getElementById('root')!).render(<React.StrictMode><Reports /></React.StrictMode>);
