import { defineConfig } from 'vitest/config'

/**
 * Emulator-backed tests: security rules, and the adapter's SDK wiring.
 *
 * Both need a live Firestore emulator, which `scripts/rules-test.mjs` starts.
 * They share one instance, so files must not run in parallel — two files seeding
 * the same collection would race and fail intermittently, which is the worst kind
 * of test failure to debug.
 */
export default defineConfig({
  test: {
    include: ['tests/rules/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
