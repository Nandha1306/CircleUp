import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IncomingCalls } from '../../packages/calls-ui/IncomingCalls';
import type { RingingCall } from '../../packages/calls-ui/ringer';
import '../../packages/browser/style.css';

// Synthetic incoming call. No room, microphone, camera or service is opened.
const incoming: RingingCall = {
  circle: { id: 'fixture-circle', name: 'Fixture circle', status: 'active' },
  caller: 'Fixture caller',
  call: { id: 'first', mode: 'video', status: 'ringing', startedBy: 'peer', response: 'none', declinedCount: 0,
    expiresAt: new Date(Date.now() + 3600000).toISOString(), ringsUntil: new Date(Date.now() + 30000).toISOString() },
};
function Fixture() {
  const [ringing, setRinging] = useState<RingingCall[]>([]);
  const [result, setResult] = useState('');
  return <main className="cu-shell">
    <button type="button" onClick={() => { setResult(''); setRinging([{ ...incoming, call: { ...incoming.call, id: crypto.randomUUID() } }]); }}>Ring fixture</button>
    <p role="status">{result}</p>
    <IncomingCalls modal ringing={ringing} inCall={false}
      answer={(_call, audioOnly) => { setResult(audioOnly ? 'Answered audio only' : 'Answered video'); setRinging([]); }}
      decline={() => { setResult('Declined'); setRinging([]); }} />
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
