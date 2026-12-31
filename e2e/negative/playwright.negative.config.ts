import { defineConfig } from '@playwright/test'
import baseConfig from '../../playwright.config'

/**
 * Negative probe config (NOT part of the official npm run test:e2e suite).
 *
 * Every test in ./isolation-negative.negative.ts is expected to FAIL in the isolation
 * guard fixture. Run deliberately and verify the guard messages:
 *   npx playwright test --config=e2e/negative/playwright.negative.config.ts
 */
export default defineConfig({
  ...baseConfig,
  testDir: '.',
  testMatch: '**/*.negative.ts',
  outputDir: './.artifacts',
  reporter: [['list']],
  workers: 1,
  fullyParallel: false,
  retries: 0,
})
