import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createMobileApi } from '../mobile/features/auth/api';
import { LoginController } from '../mobile/features/auth/controller';
import { createMediaClient } from '../../packages/media-client';
import { Album } from './features/Album';
import './style.css';

/** Show sign-in and the album in a small demo page. */
function App() {
  // Browser talks to its same-origin gateway/proxy. Tokens remain in memory.
  const controller = useMemo(() => new LoginController(createMobileApi('/v1')), []);

  const media = useMemo(
    () => createMediaClient('/v1', () => controller.accessToken()),
    [controller],
  );

  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);

  const [email, setEmail] = useState(''),
    [code, setCode] = useState(''),
    [group, setGroup] = useState<string>();

  useEffect(() => {
    if (state.screen === 'groups') setCode('');
    if (state.screen === 'email') setGroup(undefined);
  }, [state.screen]);

  const selected =
    state.screen === 'groups' ? state.groups.find(item => item.id === group) : undefined;

  return (
    <div className="app">
      <aside>
        <a className="brand" href="/">
          ◉ CircleUp
        </a>
        <p className="sidebar-caption">A little closer, together.</p>
        <div className="nav-label">YOUR SPACE</div>
        <div className="nav-selected">Shared photos</div>
        <div className="sidebar-footer">Make room for your moments.</div>
      </aside>
      <main>
        <header>
          <span>YOUR CIRCLE / {selected?.name ?? 'WELCOME'}</span>
          {state.screen === 'groups' && (
            <button
              className="secondary"
              onClick={() => {
                setGroup(undefined);
                void controller.logout();
              }}
            >
              Sign out
            </button>
          )}
        </header>
        {state.screen !== 'groups' ? (
          <section className="sign-in">
            <p className="eyebrow">WELCOME TO CIRCLEUP</p>
            <h1>
              Your people.
              <br />
              Your shared moments.
            </h1>
            <p>Sign in to open your group albums.</p>
            <form
              onSubmit={e => {
                e.preventDefault();

                void (state.screen === 'email'
                  ? controller.requestCode(email)
                  : controller.verify(code));
              }}
            >
              {state.screen === 'email' ? (
                <label>
                  Email address
                  <input
                    type="email"
                    autoComplete="email"
                    required
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                  />
                </label>
              ) : (
                <label>
                  Six-digit email code
                  <input
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]{6}"
                    required
                    value={code}
                    onChange={e => setCode(e.target.value)}
                  />
                </label>
              )}
              <button disabled={state.busy}>
                {state.busy
                  ? 'Please wait…'
                  : state.screen === 'email'
                    ? 'Send sign-in code'
                    : 'Open my groups'}
              </button>
              {state.screen === 'code' && (
                <button
                  type="button"
                  className="secondary"
                  disabled={state.busy}
                  onClick={() => controller.editEmail()}
                >
                  Change email
                </button>
              )}
            </form>
            {state.error && (
              <p role="alert" className="error">
                {state.error}
              </p>
            )}
          </section>
        ) : (
          <>
            <div className="group-heading">
              <div>
                <p className="eyebrow">YOUR PEOPLE, TOGETHER</p>
                <h1>{selected?.name ?? 'Your circles'}</h1>
              </div>
              <label>
                Choose group
                <select
                  aria-label="Choose group"
                  value={group ?? ''}
                  onChange={e => setGroup(e.target.value || undefined)}
                >
                  <option value="">Select a group</option>
                  {state.groups.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {selected ? (
              <Album key={selected.id} client={media} group={selected.id} />
            ) : (
              <div className="empty">
                <h2>Choose your circle</h2>
                <p>Open a group to share and explore its photos.</p>
              </div>
            )}
            {state.nextCursor && (
              <button
                className="secondary"
                disabled={state.busy}
                onClick={() => void controller.loadGroups(true)}
              >
                More groups
              </button>
            )}
            {state.error && (
              <p role="alert" className="error">
                {state.error}
              </p>
            )}
          </>
        )}
      </main>
    </div>
  );
}

export default App;
