import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LiveLocation } from '../../packages/location-ui/LiveLocation';
import type { MapProps } from '../../packages/location-ui/model';
import { LocationConsent, LocationLayout } from '../../apps/web/LocationLayout';
import { browserLocationBridge } from '../../apps/web/location-bridge';
import '../../apps/web/theme.css';

// The map is deliberately a fixture renderer. Location transport and the browser bridge are real.
function FixtureMap({ foreground }: MapProps) {
  useEffect(() => {
    const update = () => foreground(!document.hidden);
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [foreground]);
  return <div aria-label="Synthetic map" style={{ height: 'clamp(400px, 62vh, 720px)', overflow: 'hidden', borderRadius: 16, position: 'relative', background: '#e4ebe8' }}>
    <svg viewBox="0 0 600 450" preserveAspectRatio="xMidYMid slice" width="100%" height="100%" aria-hidden="true">
      <path d="M0 0H105C80 80 115 160 85 250S98 390 65 450H0Z" fill="#bdd9e8" />
      <path d="M420 290Q500 240 600 275V450H350Q360 360 420 290Z" fill="#cdddcb" />
      <g fill="none" stroke="#fff" strokeWidth="13" strokeLinecap="round">
        <path d="M175 -20Q190 110 300 205T340 480" />
        <path d="M70 260Q240 245 355 200T630 145" />
        <path d="M260 176L480 -20M330 325L620 240M130 450L270 315" strokeWidth="8" />
      </g>
    </svg>
    <small style={{ position: 'absolute', bottom: 8, left: 8, background: 'white', padding: '4px 8px', borderRadius: 6 }}>Synthetic map</small>
  </div>;
}
FixtureMap.LocationLayout = LocationLayout;
FixtureMap.LocationConsent = LocationConsent;
const session = {
  identity: { userId: 'fixture-user', sessionId: 'fixture-session', email: 'fixture@example.test', expiresAt: Date.now() + 3600000 },
  access: async () => 'fixture-token',
};
const bridge = browserLocationBridge;
const Line = ({ text }: { text: string }) => <p>{text}</p>;
const Button = ({ label, press, disabled }: { label: string; press(): void; disabled: boolean }) =>
  <button type="button" disabled={disabled} onClick={press}>{label}</button>;
function Fixture() {
  const [hidden, setHidden] = useState(false);
  function toggle() {
    const next = !hidden;
    Object.defineProperty(document, 'hidden', { configurable: true, value: next });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: next ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    setHidden(next);
  }
  return <main className="cu-shell member-app" style={{ padding: 24 }}>
    <button type="button" onClick={toggle}>{hidden ? 'Show fixture page' : 'Hide fixture page'}</button>
    <LiveLocation id="00000000-0000-4000-8000-000000000003" session={session} MapView={FixtureMap}
      locationBridge={bridge} arrivalAlerts Line={Line} Button={Button} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
