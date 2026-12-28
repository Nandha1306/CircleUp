import React from 'react';
import { createRoot } from 'react-dom/client';
import { setSession } from '../../packages/browser/api';
import { Editor } from '../../apps/admin/features/policies/Editor';

// The local test server supplies a short-lived synthetic admin credential, never a deployed account.
async function start() {
  const response = await fetch('/fixture/session', { cache: 'no-store' });
  setSession(await response.json());
  const domain = new URLSearchParams(location.search).get('domain') ?? 'expenses';

  createRoot(document.getElementById('root')!).render(
    <Editor domain={domain as 'expenses' | 'events' | 'calls'} />,
  );
}
void start();
