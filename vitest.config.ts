import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Temporary review checkouts under .tmp are separate projects. Run only this
  // workspace's maintained suite so a local scratch clone cannot change CI.
  test: {
    include: [
      'tests/**/*.test.ts',
      // Native SDK mocks run as JS so React Native's global declarations do
      // not alter server fetch/timer types; the app has its own TS check.
      'tests/**/*.test.mjs',
      'services/groups/src/integration.test.ts',
      'services/groups/src/eligibility.test.ts',
      'services/events/src/*.test.ts',
    ],
  },
});
