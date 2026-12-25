import { defineConfig } from 'vite';
import { Agent } from 'node:https';
import { readFileSync } from 'node:fs';

/** Dev server settings: which backend /v1 is forwarded to in each mode. */
export default defineConfig(({ mode }) => ({
  // Gateway mode keeps browser requests same-origin at Vite, then forwards
  // them over verified HTTPS to APISIX. Default mode uses the existing mock.
  server: {
    ...(['member', 'gateway'].includes(mode)
      ? {
          https: {
            key: readFileSync((process.env.CIRCLEUP_LOCAL_TLS_DIR ?? '.tmp/gateway/edge') + '/key.pem'),
            cert: readFileSync((process.env.CIRCLEUP_LOCAL_TLS_DIR ?? '.tmp/gateway/edge') + '/cert.pem'),
          },
        }
      : {}),
    proxy: {
      '/v1': ['member', 'gateway'].includes(mode)
        ? {
            target: 'https://localhost:18443',
            changeOrigin: true,
            ws: true,
            // Trust only our generated development CA for this outbound connection.
            agent: new Agent({
              ca: readFileSync(
                process.env.CIRCLEUP_GATEWAY_CA_FILE ??
                  new URL('../../.tmp/gateway/ca/cert.pem', import.meta.url),
              ),
            }),
          }
        : mode === 'album'
          ? 'http://127.0.0.1:17881'
          : 'http://127.0.0.1:17880',
    },
  },
}));
