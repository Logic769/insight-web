import { test as base, expect } from '@playwright/test'
import { getMockApi } from './mock-api'

/**
 * Shared test with a per-test isolation guard.
 *
 * Every /api/** request is answered by the mock router; requests outside the E2E Vite
 * origin are aborted. After each test the guard fails the test if any /api request was
 * unmatched (599/598) or any non-app http(s) request was attempted, so real backend or
 * external network access can never pass silently.
 */
export const test = base.extend<{ isolationGuard: void }>({
  isolationGuard: [
    async ({ page }, use) => {
      await use()
      const api = getMockApi(page)
      if (!api) {
        throw new Error(
          'isolation guard: mockApi(page) was not installed for this test; refusing to skip the network guard',
        )
      }
      const unmatched = api.requests
        .filter((item) => item.unmatched)
        .map((item) => `${item.method} ${item.path} -> ${item.status}`)
      expect(
        unmatched,
        `unmatched /api requests (no mock route): ${unmatched.join('; ') || '(none)'}`,
      ).toEqual([])
      expect(
        api.externalRequests,
        `blocked non-app http(s) requests: ${api.externalRequests.join('; ') || '(none)'}`,
      ).toEqual([])
    },
    { auto: true },
  ],
})

export { expect }
