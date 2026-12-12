import React from 'react';
import { createRoot } from 'react-dom/client';

function App() {
  return (
    <main style={{ padding: '10vw', fontFamily: 'system-ui', color: '#0F3D5E' }}>
      <h1>CircleUp</h1>
      <p>Stage A · Member web workspace</p>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
