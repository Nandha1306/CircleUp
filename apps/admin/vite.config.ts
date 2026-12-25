import { defineConfig } from 'vite';
import { Agent } from 'node:https';
import { readFileSync } from 'node:fs';

/** Dev server settings: forward /v1 to the gateway or the local mock. */
export default defineConfig(({ mode }) => ({
  // Use the same gateway and certificate trust policy as the member web app.
  server: {
    ...(mode === 'gateway'
      ? {
          https: {
            key: readFileSync((process.env.CIRCLEUP_LOCAL_TLS_DIR ?? '.tmp/gateway/edge') + '/key.pem'),
            cert: readFileSync((process.env.CIRCLEUP_LOCAL_TLS_DIR ?? '.tmp/gateway/edge') + '/cert.pem'),
          },
        }
      : {}),
    proxy: {
      '/v1':
        mode === 'gateway'
          ? {
              target: 'https://localhost:18443',
              changeOrigin: true,
              ws: true,
              // TLS verification remains enabled even though the CA is local.
              agent: new Agent({
                ca: readFileSync(
                  process.env.CIRCLEUP_GATEWAY_CA_FILE ??
                    new URL('../../.tmp/gateway/ca/cert.pem', import.meta.url),
                ),
              }),
            }
          : 'http://127.0.0.1:17880',
    },
  },
}));
