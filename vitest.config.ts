import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Temporary review checkouts under .tmp are separate projects. Run only this
  // workspace's maintained suite so a local scratch clone cannot change CI.
  test: {
    include: [
      'tests/**/*.test.ts',
      'services/groups/src/integration.test.ts',
      'services/groups/src/eligibility.test.ts',
    ],
  },
});
