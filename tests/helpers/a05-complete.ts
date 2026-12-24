import { vi } from 'vitest';
import { startLocalProviders } from '../../scripts/local/providers';

/** Tests and the persistent local app use the same real service composition. */
export async function completeEnvironment() {
  const providers = await startLocalProviders();
  return {
    ...providers,
    async close() {
      try { await providers.close(); }
      finally { vi.unstubAllEnvs(); }
    },
  };
}
