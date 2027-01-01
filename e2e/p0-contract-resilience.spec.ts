import { test, expect } from './support/test'
import { mockApi, json, errorResponse, contractError, contractOk } from './support/mock-api'
import { contract } from './support/contract'
import { loginAs, loginViaForm, STORAGE_KEYS, storageSnapshot } from './support/actions'
import {
  USER_A,
  ADMIN,
  articleItems,
  listMeta,
  articleDetail,
  extractionField,
  loginData,
  searchPayload,
} from './support/data'
import type { ArticleDetail } from '../src/api/article'

const LOGIN = /^\/api\/v1\/auth\/login$/
const ARTICLES = /^\/api\/v1\/articles$/
const DETAIL = /^\/api\/v1\/articles\/[^/]+$/
const CHECKLIST = /^\/api\/v1\/articles\/[^/]+\/checklist$/
const SEARCH = /^\/api\/v1\/search$/

function projectDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return articleDetail({
    extractions: {
      project_application: {
        program_name: extractionField('重点研发计划', { verified: true, confidence: 0.9 }),
        materials: extractionField('营业执照复印件', { verified: false, confidence: 1 }),
      },
    },
    ...overrides,
  })
}

test.describe('G 契约、弱网与作业状态', () => {
  test('[G01] 成功信封：解包+meta 分页映射；204/空响应不崩', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(ARTICLES, () =>
      json(articleItems(10), {
        total: 25,
        limit: 10,
        offset: 0,
        sort: 'published_desc',
        undated_excluded: 2,
      }),
    )
    api.onGet(DETAIL, () => json(articleDetail({ is_favorite: false })))
    api.onPost(/^\/api\/v1\/me\/favorites$/, () => ({ status: 204, body: undefined }))
    await loginAs(page, USER_A, '/category')
    await expect(page.locator('.results .card')).toHaveCount(10)
    await expect(page.locator('.status')).toContainText('共 25 条公告')
    await expect(page.locator('.pager__summary')).toHaveText('第 1 / 3 页')
    await page.goto('/article/art-001')
    await expect(page.locator('.head__title')).toBeVisible()
    await page.locator('.head__actions .btn').click()
    await expect(page.locator('.head__actions .btn')).toContainText('已收藏')
    const favoriteCall = api.last('POST', /^\/api\/v1\/me\/favorites$/)
    expect(favoriteCall?.status).toBe(204)
    await expect(page.locator('.head__title')).toBeVisible()
  })

  test('[G02] HTTP 200 但业务码非 0：抛错并保留业务消息、不自动重试', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(ARTICLES, () => ({
      status: 200,
      body: { code: 40001, msg: '业务处理失败示例', data: null },
    }))
    await loginAs(page, USER_A, '/category')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败')
    await expect(page.locator('.empty__desc')).toContainText('业务处理失败示例')
    await expect(page.locator('.status')).toContainText('本次加载失败')
    await page.waitForTimeout(700)
    expect(api.count('GET', ARTICLES)).toBe(1)
  })

  test('[G03] 双形状错误解析：旧 error 对象与当前信封都保留消息/机器码', async ({ page }) => {
    const api = await mockApi(page)
    let mode: 'legacy-detail' | 'legacy-checklist' = 'legacy-detail'
    api.onGet(DETAIL, () =>
      mode === 'legacy-detail'
        ? {
            status: 404,
            body: {
              error: {
                code: 'article_not_found',
                message: '旧格式文章不存在',
                details: { resource: 'article' },
              },
            },
          }
        : json(projectDetail()),
    )
    api.onGet(CHECKLIST, () => ({
      status: 404,
      body: { error: { code: 'checklist_not_found', message: '旧格式无清单' } },
    }))
    await loginAs(page, USER_A, '/article/art-001')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败')
    await expect(page.locator('.empty__desc')).toContainText('旧格式文章不存在')
    mode = 'legacy-checklist'
    await page.reload()
    await expect(page.locator('.head__title')).toBeVisible()
    await expect(page.locator('.card__title', { hasText: '申报准备清单' })).toBeVisible()
    await expect(page.locator('.card__error')).toHaveCount(0)
    await expect(
      page.getByText('该公告已抽取到申报要素，可由管理员生成申报准备清单。'),
    ).toBeVisible()
    expect(api.count('GET', DETAIL)).toBe(2)
  })

  test('[G04] 422 参数校验：保留消息/details、不自动重试、修正后可重交', async ({ page }) => {
    const api = await mockApi(page)
    let invalid = true
    api.onPost(LOGIN, () =>
      invalid ? contractError('error-422-details') : json(loginData(USER_A)),
    )
    await page.goto('/login')
    await loginViaForm(page, 'alice', 'Fake-pass-123')
    await expect(page.locator('.el-alert__title')).toContainText('请求参数校验失败')
    expect(api.count('POST', LOGIN)).toBe(1)
    await expect(page.locator('.login__submit')).toBeEnabled()
    const lockRaw = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.lock)
    if (lockRaw) {
      const lock = JSON.parse(lockRaw) as { accounts?: Record<string, { failed: number }> }
      expect(lock.accounts?.alice?.failed ?? 0).toBe(0)
    }
    const fixture = contract('error-422-details')
    const details = (fixture.body as { details?: unknown[] }).details
    expect(Array.isArray(details)).toBe(true)
    expect((details ?? []).length).toBeGreaterThan(0)
    await page.waitForTimeout(600)
    expect(api.count('POST', LOGIN)).toBe(1)
    invalid = false
    await page.locator('.login__submit').click()
    await page.waitForURL((url) => url.pathname === '/')
    expect(api.count('POST', LOGIN)).toBe(2)
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBe(
      'e2e-fake-token-alice',
    )
  })

  test('[G05] 401/403：401 不重试并清会话；403 不重试提示无权限且不误清会话', async ({ page }) => {
    const api = await mockApi(page)
    let mode: '401' | '403' = '401'
    api.onGet(ARTICLES, (call) => {
      if (call.query.get('limit') === '100') {
        return json([], listMeta(0, 100, 0))
      }
      return mode === '401' ? contractError('error-401') : contractError('error-403')
    })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    await page.goto('/category')
    await page.waitForURL((url) => url.pathname === '/login')
    expect(new URL(page.url()).searchParams.get('redirect')).toBe('/category')
    let stored = await storageSnapshot(page)
    expect(stored[STORAGE_KEYS.token]).toBeUndefined()
    const categoryCalls = () =>
      api.calls('GET', ARTICLES).filter((item) => item.query.limit?.[0] === '10')
    expect(categoryCalls()).toHaveLength(1)
    expect(categoryCalls()[0].status).toBe(401)
    mode = '403'
    await loginAs(page, USER_A, '/category')
    await expect(page.locator('.category')).toHaveAttribute('data-state', 'forbidden')
    await expect(page.locator('.empty__title')).toHaveText('无权限查看分类公告')
    await expect(page.locator('.empty__desc')).toContainText('请联系管理员')
    await expect(page).toHaveURL(/\/category/)
    await page.waitForTimeout(600)
    stored = await storageSnapshot(page)
    expect(stored[STORAGE_KEYS.token]).toBe('e2e-fake-token-alice')
    expect(categoryCalls()).toHaveLength(2)
    expect(categoryCalls()[1].status).toBe(403)
  })

  test('[G06] 404 业务码区分：文章 40401 / 清单 40402 / 作业 404', async ({ page }) => {
    const api = await mockApi(page)
    let mode: 'article-missing' | 'checklist-missing' = 'article-missing'
    api.onGet(DETAIL, () =>
      mode === 'article-missing' ? contractError('error-404-article') : json(projectDetail()),
    )
    api.onGet(CHECKLIST, () => contractError('error-404-checklist'))
    await loginAs(page, USER_A, '/article/art-001')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败')
    await expect(page.locator('.empty__desc')).toContainText('文章不存在')
    await expect(page.locator('.empty').getByRole('button', { name: '重新加载' })).toBeVisible()
    mode = 'checklist-missing'
    await page.reload()
    await expect(page.locator('.head__title')).toBeVisible()
    await expect(page.locator('.card__title', { hasText: '申报准备清单' })).toBeVisible()
    await expect(page.locator('.card__error')).toHaveCount(0)
    api.onGet(/^\/api\/v1\/jobs\/job-missing$/, () =>
      errorResponse(404, '作业不存在', { code: 40403, error: { code: 'job_not_found' } }),
    )
    await loginAs(page, ADMIN, '/jobs?id=job-missing')
    await expect(page.locator('.jobs__note')).toContainText('作业不存在或已过期（已停止轮询）')
    await page.waitForTimeout(1300)
    expect(api.count('GET', /^\/api\/v1\/jobs\/job-missing$/)).toBe(1)
  })

  test('[G07] 409 区分：清单锁 40901 / 不适用 40902 展示不同可读消息', async ({ page }) => {
    const api = await mockApi(page)
    let attempt = 0
    api.onGet(DETAIL, () => json(projectDetail()))
    api.onGet(CHECKLIST, () => contractError('error-404-checklist'))
    api.onPost(CHECKLIST, () => {
      attempt += 1
      return attempt === 1
        ? contractError('error-409-lock')
        : contractError('error-409-not-applicable')
    })
    await loginAs(page, ADMIN, '/article/art-001')
    const card = page.locator('.card', { hasText: '申报准备清单' })
    const button = card.getByRole('button', { name: '生成申报清单' })
    await button.click()
    await expect(card.locator('.card__error[role="alert"]')).toContainText(
      '清单正在生成，请稍后重试',
    )
    const lockMessage = (await card.locator('.card__error').innerText()).trim()
    await button.click()
    await expect(card.locator('.card__error[role="alert"]')).toContainText(
      '该文章不是项目申报类，无法生成清单',
    )
    const otherMessage = (await card.locator('.card__error').innerText()).trim()
    expect(otherMessage).not.toBe(lockMessage)
    expect(api.count('POST', CHECKLIST)).toBe(2)
    await expect(page.locator('.head__title')).toBeVisible()
    await expect(page.locator('.body--rich')).toContainText('申报正文第一段')
    await expect(button).toBeEnabled()
  })

  test('[G08] 429/503 + Retry-After：按头等待后重试；429 无头不立即重打；超上限不阻塞', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const all = articleItems(10)
    let articleCalls = 0
    api.onGet(ARTICLES, (call) => {
      if (call.query.get('limit') !== '10') {
        return json([], listMeta(0, 10, 0))
      }
      articleCalls += 1
      if (articleCalls === 1) {
        return {
          status: 429,
          headers: { 'retry-after': '1' },
          body: {
            code: 42901,
            msg: '请求过于频繁，请稍后再试',
            data: null,
            error: { code: 'too_many_jobs', retry_after_seconds: 1 },
          },
        }
      }
      return json(all, listMeta(10, 10, 0))
    })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    await page.goto('/category')
    await expect(page.locator('.results .card')).toHaveCount(10, { timeout: 8000 })
    expect(articleCalls).toBe(2)
    // Deterministic wait check: the gap between the two mock-received requests must
    // reflect Retry-After: 1 (>=900ms), independent of page load / scheduler time.
    const retryCalls429 = api
      .calls('GET', ARTICLES)
      .filter((item) => item.query.limit?.[0] === '10')
    expect(retryCalls429).toHaveLength(2)
    const gap429 = retryCalls429[1].receivedAt - retryCalls429[0].receivedAt
    expect(gap429).toBeGreaterThanOrEqual(900)
    expect(gap429).toBeLessThan(10_000)
    await expect(page.locator('.empty')).toHaveCount(0)
    // 503 with Retry-After on search.
    let searchCalls = 0
    api.onGet(SEARCH, () => {
      searchCalls += 1
      if (searchCalls === 1) {
        const fixture = contract('error-503-retry-after')
        return { status: 503, headers: { 'retry-after': '1' }, body: fixture.body }
      }
      return json(searchPayload())
    })
    await page.goto('/search?q=项目申报')
    await expect(page.locator('.results .card').first()).toBeVisible({ timeout: 8000 })
    expect(searchCalls).toBe(2)
    const retryCalls503 = api.calls('GET', SEARCH)
    expect(retryCalls503).toHaveLength(2)
    const gap503 = retryCalls503[1].receivedAt - retryCalls503[0].receivedAt
    expect(gap503).toBeGreaterThanOrEqual(900)
    expect(gap503).toBeLessThan(10_000)
    // 429 without Retry-After must fail without retry: exactly one request and no
    // follow-up attempt even after the normal backoff window (deterministic count).
    let noHeaderCalls = 0
    api.onGet(ARTICLES, () => {
      noHeaderCalls += 1
      return contractError('error-429-no-retry-after')
    })
    await page.goto('/category')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败')
    await expect(page.locator('.empty__desc')).toContainText('登录尝试过于频繁，请稍后再试')
    expect(noHeaderCalls).toBe(1)
    await page.waitForTimeout(1200)
    expect(noHeaderCalls).toBe(1)
    // Retry-After above the 30s cap: surface the error instead of blocking (default
    // expect timeout guards against a 40s wait); no retry attempt is issued.
    let overCapCalls = 0
    api.onGet(ARTICLES, () => {
      overCapCalls += 1
      return {
        status: 429,
        headers: { 'retry-after': '40' },
        body: { code: 42901, msg: '请求过于频繁，请稍后再试', data: null },
      }
    })
    await page.goto('/category')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败')
    await expect(page.locator('.empty__desc')).toContainText('请求过于频繁')
    expect(overCapCalls).toBe(1)
    await page.waitForTimeout(1200)
    expect(overCapCalls).toBe(1)
  })

  test('[G09] 断网/恢复：GET 有限重试带退避、POST 不自动重放、恢复后手动重试成功', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const all = articleItems(10)
    let articleCalls = 0
    api.onGet(ARTICLES, (call) => {
      if (call.query.get('limit') !== '10') {
        return json([], listMeta(0, 10, 0))
      }
      articleCalls += 1
      if (articleCalls <= 3) return { abort: 'failed' }
      return json(all, listMeta(10, 10, 0))
    })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    await page.goto('/category')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败', { timeout: 8000 })
    await expect(page.locator('.empty__desc')).toContainText('无法连接后端服务')
    expect(articleCalls).toBe(3)
    // Two retries (500ms*2^attempt, ±20% jitter): timestamp gap proves backoff happened.
    const retryCalls = api.calls('GET', ARTICLES).filter((item) => item.query.limit?.[0] === '10')
    expect(retryCalls).toHaveLength(3)
    const retrySpan = retryCalls[2].receivedAt - retryCalls[0].receivedAt
    expect(retrySpan).toBeGreaterThanOrEqual(1100)
    expect(retrySpan).toBeLessThan(10_000)
    await expect(page.locator('.app__progress')).toHaveCount(0)
    await page.locator('.empty').getByRole('button', { name: '重试' }).click()
    await expect(page.locator('.results .card')).toHaveCount(10)
    expect(articleCalls).toBe(4)
    // POST must not be replayed automatically.
    await page.goto('/login')
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    let loginCalls = 0
    api.onPost(LOGIN, () => {
      loginCalls += 1
      if (loginCalls === 1) return { abort: 'failed' }
      return json(loginData(USER_A))
    })
    await loginViaForm(page, 'alice', 'Fake-pass-123')
    await expect(page.locator('.el-alert__title')).toContainText('网络异常')
    await expect(page.locator('.login__submit')).toBeEnabled()
    await expect(page.locator('.login__submit')).not.toHaveClass(/is-loading/)
    await expect(page.locator('.app__progress')).toHaveCount(0)
    await page.waitForTimeout(700)
    expect(loginCalls).toBe(1)
    await page.locator('.login__submit').click()
    await page.waitForURL((url) => url.pathname === '/')
    expect(loginCalls).toBe(2)
  })

  test('[G09-timeout] 请求超时：10s 超时归类为网络错误、可手动重试', async ({ page }) => {
    const api = await mockApi(page)
    let calls = 0
    api.onPost(LOGIN, () => {
      calls += 1
      if (calls === 1) return { delayMs: 11_000, ...json(loginData(USER_A)) }
      return json(loginData(USER_A))
    })
    await page.goto('/login')
    await loginViaForm(page, 'alice', 'Fake-pass-123')
    await expect(page.locator('.login__submit')).toHaveClass(/is-loading/)
    await expect(page.locator('.el-alert__title')).toContainText('请求超时', { timeout: 15_000 })
    await expect(page.locator('.login__submit')).toBeEnabled()
    expect(calls).toBe(1)
    await page.locator('.login__submit').click()
    await page.waitForURL((url) => url.pathname === '/')
    expect(calls).toBe(2)
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBe(
      'e2e-fake-token-alice',
    )
  })

  test('[G11a] job 轮询状态：queued→running(progress/attempts)→partial；degraded/budget/failed 展示', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const sequence = ['jobs-queued', 'jobs-running-progress', 'jobs-succeeded-partial']
    const requestsByJob = new Map<string, number>()
    api.onGet(/^\/api\/v1\/jobs\/[^/]+$/, (call) => {
      const id = call.path.split('/').pop() ?? ''
      const index = requestsByJob.get(id) ?? 0
      requestsByJob.set(id, index + 1)
      if (id === 'job-1') {
        const name = sequence[Math.min(index, sequence.length - 1)]
        return contractOk(name)
      }
      if (id === 'job-degraded') return contractOk('jobs-succeeded-degraded')
      if (id === 'job-deferred') return contractOk('jobs-budget-deferred')
      if (id === 'job-failed') return contractOk('jobs-failed')
      return errorResponse(404, '作业不存在', { code: 40403 })
    })
    await loginAs(page, ADMIN, '/jobs?id=job-1')
    await expect(page.locator('.jobs__card-head')).toContainText('运行中', { timeout: 8000 })
    await expect(page.locator('.jobs__counts')).toContainText(
      '成功 2 / 运行 1 / 排队 2 / 重试 1 / 失败 0 / 跳过 0（共 6）',
    )
    await expect(page.locator('.jobs__meta')).toContainText(
      '模型尝试 4 次，重试 1 次，预算延迟 0 次，最大尝试 3',
    )
    await expect(page.locator('.jobs__card-head')).toContainText('部分完成（成功 4 / 失败 1）', {
      timeout: 8000,
    })
    await expect(page.locator('.el-alert').filter({ hasText: '部分完成' })).toContainText(
      '部分完成',
    )
    await expect(page.locator('.el-alert').filter({ hasText: '部分完成' })).toContainText(
      '成功 4 / 失败 1',
    )
    await expect(page.locator('.jobs__note')).toContainText('作业已结束，停止轮询')
    await page.waitForTimeout(1300)
    expect(requestsByJob.get('job-1')).toBe(3)
    // Degraded completion must not be shown as plain success.
    await page.goto('/jobs?id=job-degraded')
    await expect(page.locator('.jobs__card-head')).toContainText('已降级完成（功能受限）')
    await expect(page.locator('.el-alert')).toContainText('已降级完成（功能受限）')
    await expect(page.locator('.jobs__note')).toContainText('作业已结束，停止轮询')
    expect(requestsByJob.get('job-degraded')).toBe(1)
    // Budget-deferred queued job（旧服务无 recovery）也显示已暂停与重试提示，不显示失败。
    await page.goto('/jobs?id=job-deferred')
    await expect(page.locator('.jobs__card-head')).toContainText('已暂停')
    await expect(page.locator('.jobs__card-head')).not.toContainText('失败')
    await expect(page.locator('.el-alert')).toContainText('作业已暂停')
    await expect(page.locator('.el-alert')).toContainText('LLM 预算已达硬上限，已阻止新请求')
    await expect(page.locator('.el-alert')).toContainText('57 秒')
    await expect(page.locator('.jobs__counts')).toContainText('成功 0 / 运行 0 / 排队 3 / 重试 2')
    await expect(page.locator('.jobs__meta')).toContainText('预算延迟 2 次')
    await page.waitForTimeout(1200)
    expect(requestsByJob.get('job-deferred')).toBe(1)
    // Failed job: error category + message, polling stops.
    await page.goto('/jobs?id=job-failed')
    await expect(page.locator('.jobs__card-head')).toContainText('失败')
    await expect(page.locator('.el-alert')).toContainText('作业失败')
    await expect(page.locator('.jobs__card')).not.toContainText('provider_timeout')
    await expect(page.locator('.el-alert')).toContainText('分析失败，请稍后重试')
    await expect(page.locator('.jobs__note')).toContainText('作业已结束，停止轮询')
    await page.waitForTimeout(1200)
    expect(requestsByJob.get('job-failed')).toBe(1)
  })

  test('[G11b] job 轮询生命周期：hidden 暂停、回前台立即拉、卸载取消定时器与在途请求', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    let delayMs = 0
    api.onGet(/^\/api\/v1\/jobs\/job-2$/, () => ({
      ...(delayMs ? { delayMs } : {}),
      ...contractOk('jobs-running-progress'),
    }))
    await loginAs(page, ADMIN, '/jobs?id=job-2')
    const calls = () => api.count('GET', /^\/api\/v1\/jobs\/job-2$/)
    await expect.poll(calls).toBe(1)
    await page.waitForTimeout(1200)
    await expect.poll(calls).toBeGreaterThanOrEqual(2)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    const hiddenCount = calls()
    await page.waitForTimeout(1600)
    expect(calls()).toBe(hiddenCount)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(calls).toBe(hiddenCount + 1)
    // Let one poll start, then unmount while it is in flight.
    delayMs = 800
    const beforeUnmount = calls()
    await expect.poll(calls, { timeout: 5000 }).toBeGreaterThan(beforeUnmount)
    const inFlightCount = calls()
    await page.locator('.side__link', { hasText: '个人中心' }).click()
    await page.waitForURL((url) => url.pathname === '/profile')
    await page.waitForTimeout(1300)
    expect(calls()).toBe(inFlightCount)
    expect(errors).toEqual([])
  })

  test('[G12] 停止刷新保留 job id 可手动刷新；普通用户看不到作业页；403 停止轮询', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let forbidden = true
    api.onGet(/^\/api\/v1\/jobs\/job-3$/, () => contractOk('jobs-running-progress'))
    api.onGet(/^\/api\/v1\/jobs\/job-forbidden$/, () =>
      forbidden ? contractError('error-403') : contractOk('jobs-running-progress'),
    )
    const job3Calls = () => api.count('GET', /^\/api\/v1\/jobs\/job-3$/)
    await loginAs(page, ADMIN, '/jobs?id=job-3')
    await expect(page.locator('.jobs__card-head')).toContainText('运行中')
    await page.locator('.jobs__actions').getByRole('button', { name: '停止刷新' }).click()
    await expect(page.locator('.el-alert').filter({ hasText: '自动刷新已暂停' })).toContainText(
      '已停止自动刷新，保留任务 ID',
    )
    await expect(page.locator('.jobs__id')).toContainText('job-3')
    await expect(
      page.locator('.jobs__actions').getByRole('button', { name: '停止刷新' }),
    ).toHaveCount(0)
    const stoppedCount = job3Calls()
    await page.waitForTimeout(1500)
    expect(job3Calls()).toBe(stoppedCount)
    await page.locator('.jobs__actions').getByRole('button', { name: '立即刷新' }).click()
    await expect.poll(job3Calls).toBe(stoppedCount + 1)
    await expect(page.locator('.jobs__card-head')).toContainText('运行中')
    // Regular user is redirected to 403 and never requests jobs.
    await loginAs(page, USER_A, '/jobs?id=job-3')
    await expect.poll(() => new URL(page.url()).pathname).toBe('/403')
    await expect(page.getByText('403 · 无访问权限').first()).toBeVisible()
    await expect(page.locator('.side__link', { hasText: '管理控制台' })).toHaveCount(0)
    await expect(page.locator('.side__link', { hasText: '作业状态' })).toHaveCount(0)
    const job3AfterUser = job3Calls()
    await page.waitForTimeout(400)
    expect(job3Calls()).toBe(job3AfterUser)
    // 403 on job detail: stop polling and show a clear message.
    await loginAs(page, ADMIN, '/jobs?id=job-forbidden')
    await expect(page.locator('.jobs__note')).toContainText(
      '当前账号无权限查看该作业（已停止轮询）',
    )
    await page.waitForTimeout(1300)
    expect(api.count('GET', /^\/api\/v1\/jobs\/job-forbidden$/)).toBe(1)
    forbidden = false
  })
})
