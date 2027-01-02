import type { ReactNode } from 'react';
import type { MemberAuthStep } from '../../../packages/member-ui/SignIn';

const copy: Record<MemberAuthStep, { title: string; heading: string; note: string }> = {
  email: { title: 'Your people, one day at a time', heading: 'Sign in', note: 'Plans, money, photos and calls in one circle.' },
  code: { title: 'Check your email', heading: 'Enter the code', note: 'A little closer, wherever you are.' },
  profile: { title: 'Good to meet you', heading: 'Create your account', note: 'Just a few things.' },
  parent: { title: 'One more step', heading: 'Ask a parent', note: 'A grown-up helps you in.' },
  approval: { title: 'Waiting for approval', heading: 'Waiting for approval', note: 'Your parent can approve the request after signing in.' },
  loading: { title: 'Your people, one day at a time', heading: 'Opening your account', note: 'Plans, money, photos and calls in one circle.' },
};

/** Presentation only: the shared sign-in and guardianship controllers own all transitions. */
export function MemberAuthFrame({ step, children }: { step: MemberAuthStep; children: ReactNode }) {
  const screen = copy[step];
  return <div className="member-auth" data-step={step}>
    <aside className="member-auth-art" aria-label="CircleUp">
      <span className="member-brand">CircleUp</span>
      <h1>{screen.title}</h1>
      <p>{screen.note}</p>
    </aside>
    <section className="member-auth-form" aria-label={screen.heading}>
      <h2>{screen.heading}</h2>
      {children}
    </section>
  </div>;
}
