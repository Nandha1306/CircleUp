import { defineConfig } from 'vite';
import { Agent } from 'node:https';
import { readFileSync } from 'node:fs';

export default defineConfig(({ mode }) => ({
  // Use the same gateway and certificate trust policy as the member web app.
  server: { proxy: { '/v1': mode === 'gateway' ? {
    target: 'https://localhost:18443', changeOrigin: true, ws: true,
    // TLS verification remains enabled even though the CA is local.
    agent: new Agent({ ca: readFileSync(new URL('../../.tmp/gateway/ca/cert.pem', import.meta.url)) }),
  } : 'http://127.0.0.1:17880' } },
}));
