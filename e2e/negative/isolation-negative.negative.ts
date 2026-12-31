import { test, expect } from '../support/test'
import { getMockApi, mockApi } from '../support/mock-api'

/**
 * Negative probes for the isolation guard. All three tests are expected to FAIL at
 * fixture teardown (exit code 1) when run with the negative config; each failure message
 * documents which guard caught the leak.
 */

test('negative probe 1: external /api/v1/x is blocked + recorded and fails global guard', async ({
  page,
}) => {
  await mockApi(page)
  await page.goto('/login')
  const result = await page.evaluate(async () => {
    try {
      const response = await fetch('https://example.invalid/api/v1/x')
      return { resolved: true, status: response.status }
    } catch (error) {
      return { resolved: false, error: error instanceof Error ? error.name : String(error) }
    }
  })
  expect(result.resolved).toBe(false)
  const api = getMockApi(page)
  expect(api).toBeDefined()
  expect(api?.requests.some((item) => item.url.includes('example.invalid'))).toBe(false)
  expect(api?.externalRequests).toContain('https://example.invalid/api/v1/x')
  // Fixture teardown then fails with:
  //   blocked non-app http(s) requests: https://example.invalid/api/v1/x
})

test('negative probe 2: same-origin unmocked /api path returns 599/unmatched and fails guard', async ({
  page,
}) => {
  await mockApi(page)
  await page.goto('/login')
  const result = await page.evaluate(async () => {
    const response = await fetch('/api/v2/unmocked-probe')
    const body = (await response.json()) as { code?: number; msg?: string }
    return { status: response.status, code: body.code, msg: body.msg ?? '' }
  })
  expect(result.status).toBe(599)
  expect(result.code).toBe(59900)
  expect(result.msg).toContain('E2E unmocked request')
  const api = getMockApi(page)
  expect(
    api?.requests.some(
      (item) => item.path === '/api/v2/unmocked-probe' && item.unmatched && item.status === 599,
    ),
  ).toBe(true)
  expect(api?.externalRequests).toEqual([])
  // Fixture teardown then fails with:
  //   unmatched /api requests (no mock route): GET /api/v2/unmocked-probe -> 599
})

test('negative probe 3: guarded test without mockApi fails instead of skipping guard', async ({
  page,
}) => {
  await page.goto('/login')
  await expect(page.locator('.login__title')).toBeVisible()
  // Fixture teardown then fails with:
  //   isolation guard: mockApi(page) was not installed for this test; refusing to skip the network guard
})
