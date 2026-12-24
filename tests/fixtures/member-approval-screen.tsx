import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemberSignIn } from '../../packages/member-ui/SignIn';
import { GuardianRequests } from '../../packages/member-ui/GuardianRequests';
import type { MemberSession } from '../../packages/member-ui/session';

const controls = {
  Line: ({ text }: { text: string }) => <p>{text}</p>,
  Field: ({ label, value, change }: { label: string; value: string; change(value: string): void }) =>
    <label>{label}<input aria-label={label} value={value} onChange={event => change(event.target.value)} /></label>,
  Button: ({ label, press, disabled }: { label: string; press(): void; disabled: boolean }) =>
    <button disabled={disabled} onClick={press}>{label}</button>,
};

function Fixture() {
  const session = window.memberApprovalSession;
  if (location.search === '?guardian') {
    return <GuardianRequests {...controls} session={session} changed={() => { window.familyReloaded = true; }} />;
  }
  return <>
    <MemberSignIn {...controls} origin="https://identity.example" platform="web">
      {() => <p>private app content</p>}
    </MemberSignIn>
  </>;
}

declare global {
  interface Window {
    memberApprovalSession: Pick<MemberSession, 'guardianship' | 'answerChild' | 'endLink'>;
    familyReloaded?: boolean;
    parentCall?: string;
  }
}

createRoot(document.getElementById('root')!).render(<Fixture />);
