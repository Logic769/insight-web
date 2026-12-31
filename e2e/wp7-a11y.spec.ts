import { test, expect } from './support/test'
import AxeBuilder from '@axe-core/playwright'
import { mockApi, json, errorResponse } from './support/mock-api'
import { loginAs } from './support/actions'
import {
  USER_A,
  ADMIN,
  CATEGORIES,
  CATEGORY_STATS,
  articleItem,
  listMeta,
  recommendationItem,
  todoItem,
  searchItem,
  searchGroups,
  searchPayload,
  articleDetail,
  checklist,
  jobFixture,
  daysAgo,
} from './support/data'

async function axe(page: import('@playwright/test').Page, label: string): Promise<void> {
  await expect
    .poll(() => page.locator('.fade-enter-active, .fade-leave-active').count(), { timeout: 5000 })
    .toBe(0)
  await page.waitForTimeout(200)
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  const violations = result.violations.map((item) => ({
    id: item.id,
    impact: item.impact,
    help: item.help,
    nodes: item.nodes.map((node) => ({ target: node.target, failureSummary: node.failureSummary })),
  }))
  expect(violations, `${label}: ${JSON.stringify(violations, null, 2)}`).toEqual([])
}

test.describe('WP7 可访问性：新增状态 WCAG 2.0/2.1 A+AA axe 扫描', () => {
  test('[WP7-A11Y-PROFILE] 收藏部分失败/失败项重试/确认态 axe', async ({ page }) => {
    const api = await mockApi(page)
    const items = [
      {
        article_id: 'f1',
        favorited_at: '2026-12-29T01:00:00Z',
        title: '收藏公告 f1',
        source: 'prov-sci-tech',
        url: 'https://example.invalid/f1',
        published_at: '2026-12-29 09:00:00',
        published_at_utc: '2026-12-29T01:00:00Z',
        category: 'project_application',
        category_confidence: 0.9,
        content_length: 500,
      },
      {
        article_id: 'f2',
        favorited_at: '2026-12-29T01:00:00Z',
        title: '收藏公告 f2',
        source: 'prov-sci-tech',
        url: 'https://example.invalid/f2',
        published_at: '2026-12-29 09:00:00',
        published_at_utc: '2026-12-29T01:00:00Z',
        category: 'project_application',
        category_confidence: 0.9,
        content_length: 500,
      },
    ]
    api.onGet(/^\/api\/v1\/me\/favorites$/, () =>
      json(items, { total: 2, count: 2, limit: 20, offset: 0 }),
    )
    api.onPost(/^\/api\/v1\/me\/favorites\/batch-delete$/, (call) => {
      const body = (call.body ?? {}) as { article_ids?: string[] }
      const ids = Array.isArray(body.article_ids) ? body.article_ids : []
      const results = ids.map((id) =>
        id === 'f1'
          ? {
              article_id: id,
              status: 'removed',
              removed: true,
              removed_count: 1,
              code: null,
              retryable: false,
            }
          : {
              article_id: id,
              status: 'failed',
              removed: false,
              removed_count: 0,
              code: 'db_busy',
              retryable: true,
            },
      )
      const removedCount = results.filter((item) => item.removed).length
      const favoriteTotal = items.length - removedCount
      return json(
        {
          requested_count: ids.length,
          unique_count: results.length,
          removed_count: removedCount,
          not_removed_count: results.length - removedCount,
          failed_count: results.length - removedCount,
          favorite_total: favoriteTotal,
          idempotent_replay: false,
          results,
        },
        { favorite_total: favoriteTotal, count: results.length },
      )
    })
    api.on('DELETE', /^\/api\/v1\/me\/favorites\/[^/]+$/, (call) => {
      const id = call.path.split('/').pop() ?? ''
      return id === 'f1'
        ? json({ article_id: id, favorite: false, removed: true })
        : json({ article_id: id, favorite: false, removed: false })
    })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await loginAs(page, USER_A, '/profile')
    await expect(page.locator('.list')).toContainText('收藏公告 f1')
    await page.locator('.panel__toolbar .el-checkbox').click()
    await page.getByRole('button', { name: /批量取消收藏/ }).click()
    await expect(page.getByRole('button', { name: '确认取消', exact: true })).toBeVisible()
    await axe(page, 'profile-confirm')
    await page.getByRole('button', { name: '确认取消', exact: true }).click()
    await expect(page.locator('.failed-ops')).toBeVisible()
    await expect(page.locator('.op-result')).toContainText('实际删除 1 / 未删除 1')
    await expect(page.locator('.op-result')).toContainText('成功 1 / 未变更 0 / 无效或失败 1')
    await expect(page.locator('.failed-ops__item')).toContainText('收藏公告 f2')
    await expect(page.locator('.failed-ops button', { hasText: '重试' }).first()).toBeVisible()
    await expect(page.locator('.op-result')).toHaveAttribute('aria-live', 'polite')
    await axe(page, 'profile-partial-failed-ops')
  })

  test('[WP7-A11Y-HOME] 首页局部失败/过期保留旧数据 axe', async ({ page }) => {
    const api = await mockApi(page)
    const today = daysAgo(0)
    let recFail = true
    api.onGet(/^\/api\/v1\/articles$/, (call) =>
      json(
        [
          articleItem({
            article_id: 'a1',
            published_at: `${today} 09:00:00`,
            value_score: 0.9,
            value_band: 'high',
          }),
        ],
        listMeta(1, Number(call.query.get('limit') ?? 100), 0),
      ),
    )
    api.onGet(/^\/api\/v1\/categories$/, () => json(CATEGORIES))
    api.onGet(/^\/api\/v1\/categories\/stats$/, () => json(CATEGORY_STATS))
    api.onGet(/^\/api\/v1\/recommendations$/, () =>
      recFail
        ? errorResponse(400, '推荐服务异常')
        : json([recommendationItem({ title: '恢复推荐' })], {
            total: 1,
            limit: 10,
            personalized: false,
          }),
    )
    api.onGet(/^\/api\/v1\/todos$/, () => json([todoItem(1)], { total: 1 }))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.rec')).toContainText('推荐内容加载失败')
    await expect(page.locator('.rec').getByRole('button', { name: '重试推荐' })).toBeVisible()
    await axe(page, 'home-block-error')
    // 恢复后再次刷新失败：过期旧数据 + 重试按钮
    recFail = false
    await page.getByRole('button', { name: '重试推荐' }).click()
    await expect(page.locator('.rec__item')).toContainText('恢复推荐')
    recFail = true
    await page.getByRole('button', { name: '刷新数据' }).click()
    await expect(page.locator('.rec')).toContainText('更新失败，显示上次结果')
    await expect(page.locator('.block-stale')).toHaveAttribute('aria-live', 'polite')
    await axe(page, 'home-stale-partial')
  })

  test('[WP7-A11Y-JOBS] 作业 403 与排队/熔断状态 axe', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/jobs\/job-403$/, () =>
      errorResponse(403, '当前账号无权查看该作业', { error: { code: 'job_forbidden' } }),
    )
    api.onGet(/^\/api\/v1\/jobs\/job-circuit$/, () =>
      json(
        jobFixture({
          id: 'job-circuit',
          status: 'queued',
          error: '模型服务熔断冷却中',
          error_category: 'circuit_open',
          retry_after_seconds: 45,
          retry_after_at: '2026-12-30T23:05:00Z',
        }),
      ),
    )
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await loginAs(page, ADMIN, '/jobs?id=job-403')
    await expect(page.locator('.jobs__card')).toHaveAttribute('data-state', 'forbidden')
    await expect(page.locator('.jobs__next')).toContainText('联系管理员')
    await axe(page, 'jobs-forbidden')
    await page.goto('/jobs?id=job-circuit')
    await expect(page.locator('.jobs__next')).toContainText('熔断冷却中')
    await axe(page, 'jobs-circuit')
  })

  test('[WP7-A11Y-ARTICLE] 详情长目录/弹窗 axe', async ({ page }) => {
    const api = await mockApi(page)
    const sections = Array.from(
      { length: 5 },
      (_, index) => `<h2>第 ${index + 1} 节 申报说明</h2><p>${'正文内容。'.repeat(80)}</p>`,
    ).join('')
    api.onGet(/^\/api\/v1\/articles\/art-a11y$/, () =>
      json(
        articleDetail({
          article_id: 'art-a11y',
          body_html: sections,
          is_favorite: true,
          extractions: { project_application: {} },
        }),
      ),
    )
    api.onGet(/^\/api\/v1\/articles\/art-a11y\/checklist$/, () => json(checklist('art-a11y')))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await loginAs(page, USER_A, '/article/art-a11y')
    await expect(page.locator('.toc__item')).toHaveCount(5)
    await page.locator('.toc__item').nth(1).click()
    await expect(page.locator('.toc__item--active')).toContainText('第 2 节')
    await axe(page, 'article-toc')
    await page.locator('.checklist__trigger').click()
    await expect(page.locator('.el-dialog')).toBeVisible()
    await page.waitForTimeout(250)
    await axe(page, 'article-dialog-open')
  })

  test('[WP7-A11Y-SEARCH] 搜索截断下界/提示 axe', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/search$/, () =>
      json(
        searchPayload({
          query: '项目申报',
          mode: 'semantic',
          total: 240,
          count: 2,
          truncated: true,
          undated_excluded: 1,
          groups: searchGroups([
            {
              category: 'project_application',
              count: 2,
              items: [searchItem({ article_id: 's1' }), searchItem({ article_id: 's2' })],
            },
          ]),
          semantic: { reranked: true },
        }),
        { search_history_id: null },
      ),
    )
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect(page.locator('.status')).toContainText('共找到至少 240 条结果')
    await axe(page, 'search-semantic-truncated')
  })
})
