import { useEffect, useState, type FormEvent } from 'react';
import { api, feedback, clearSession, setSession, onSessionEnd } from './api';
import { Workspace, type Pages } from './Workspace';
import { useResend } from '../member-ui/resend';

type Session = {
  expiresIn?: number;
  accessToken?: string;
  tokenType?: string;
  challengeId?: string;
  method?: string;
  expiresAt?: string;
};

// One submission at a time, especially during refresh credential rotation.
/** Sign-in screen (email code, plus authenticator for admins) that shows the workspace afterwards. */
export function Shell({
  admin = false,
  pages,
  initial,
  labels,
}: {
  admin?: boolean;
  pages: Pages;
  initial?: string;
  labels?: Record<string, string>;
}) {
  const [step, setStep] = useState<'email' | 'code' | 'mfa' | 'ready'>('email');
  const [signup, setSignup] = useState(false);
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, report] = useState('');
  const resend = useResend();

  useEffect(
    () =>
      onSessionEnd(() => {
        setEmail('');
        setStep('email');
        setSignup(false);
        report('Session ended. Sign in again.');
      }),
    [],
  );

  /** Run one action with the busy state and error message. */
  async function run(action: () => Promise<void>) {
    setBusy(true);
    report('');

    try {
      await action();
    } catch (error) {
      report(feedback(error));
    } finally {
      setBusy(false);
    }
  }

  /** Keep the tokens and show the workspace. */
  function enter(session: Session) {
    setSession(session);
    setStep('ready');
  }

  /** Handle the sign-in form for whichever step is showing. */
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { code, ...profile } = Object.fromEntries(new FormData(event.currentTarget));

    void run(async () => {
      if (step === 'email') {
        await api('/auth/otp/request', 'POST', { email });
        setStep('code');
        resend.start();
      } else if (step === 'mfa') {
        const result = await api<Session>('/auth/admin/session', 'POST', { code });
        enter({ ...result, tokenType: 'Bearer' });
      } else {
        const result = await api<Session>('/auth/otp/verify', 'POST', {
          email,
          code,
          ...(signup && { profile: { ...profile, consentVersion: 'v1' } }),
        });

        if (!admin) return enter(result);
        setSession(result);
        setStep('mfa');
      }
    });
  }

  return <main className={`cu-shell${admin ? ' cu-admin' : ''}`}>
    <header>
      <strong>CircleUp</strong> / {admin ? 'Administration' : 'Members'}
    </header>
    {import.meta.env.MODE === 'development' && <p>Mock API · Example responses only</p>}
    {step === 'ready' ? <Workspace
      retainGroups={admin}
      pages={pages}
      initial={initial}
      labels={labels}
      actions={
        <>
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                const result = await api<Session>('/auth/session/refresh', 'POST', {});

                if (admin) {
                  setSession(result);
                  setStep('mfa');
                  report('Verify your authenticator again to resume administration.');
                } else {
                  enter(result);
                  report('Session refreshed.');
                }
              })
            }
          >
            Refresh session
          </button>
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                try {
                  await api('/auth/session', 'DELETE');
                } finally {
                  clearSession();
                }

                report('Signed out.');
              })
            }
          >
            Sign out
          </button>
        </>
      }
    /> : <form key={step} onSubmit={submit}>
      <h1>{admin
        ? step === 'mfa' ? 'Enter your authenticator code' : step === 'code' ? 'Check your email' : 'Sign in to CircleUp Admin'
        : step === 'mfa' ? 'Authenticator check' : signup ? 'Create account' : 'Sign in'}</h1>
      {admin && <p className="admin-auth-help">{step === 'mfa'
        ? 'Open your authenticator app and type the 6 digits for CircleUp Admin.'
        : step === 'code' ? `Type the 6 digits we sent to ${email}.` : 'We will email you a 6-digit code.'}</p>}
      {step === 'email' ? <>
        <label>
          Email
          <input
            required
            type="email"
            autoComplete="email"
            value={email}
            onChange={e => setEmail(e.target.value.trim())}
          />
        </label>
        {!admin && <label>
          <input type="checkbox" checked={signup} onChange={e => setSignup(e.target.checked)} /> New
          member
        </label>}
      </> : <>
        <label>
          {step === 'mfa' ? (admin ? '6-digit code' : 'Authenticator code') : admin ? '6-digit code' : 'Email code for ' + email}
          <input
            required
            name="code"
            inputMode="numeric"
            pattern="[0-9]{6}"
            autoComplete="one-time-code"
          />
        </label>
        {signup && <>
          <label>
            Display name
            <input required name="displayName" maxLength={80} />
          </label>
          <label>
            Date of birth
            <input required name="dateOfBirth" type="date" />
          </label>
          <label>
            Region (two capital letters)
            <input required name="region" pattern="[A-Z]{2}" />
          </label>
          <label>
            <input required type="checkbox" /> I accept the terms and privacy policy
          </label>
        </>}
        {(!admin || step === 'code') && <button
          disabled={busy}
          type="button"
          onClick={() => {
            setStep('email');
            report('');
          }}
        >
          Use a different email
        </button>}
        {step === 'code' && <button
          disabled={busy || resend.seconds > 0}
          type="button"
          onClick={() =>
            void run(async () => {
              await api('/auth/otp/request', 'POST', { email });
              resend.start();
              report('Code sent again.');
            })
          }
        >
          {resend.seconds ? `New code in ${resend.seconds} s` : 'Resend code'}
        </button>}
      </>}
      <button disabled={busy}>{step === 'email' ? (admin ? 'Send code' : 'Request email code') : step === 'mfa' && admin ? 'Verify' : step === 'code' && admin ? 'Continue' : 'Verify'}</button>
    </form>}
    <p role="status">{busy ? 'Working…' : message}</p>
  </main>;
}
