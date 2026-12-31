import { test, expect } from './support/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
  daysAgo,
} from './support/data'

const EVIDENCE_ROOT = resolve(process.cwd(), 'e2e', 'evidence', 'wp7-states')
interface MatrixMeta {
  browser: string
  channel: string
  viewport: { width: number; height: number }
  deviceScaleFactor: number
  zoom: string
  primary: boolean
}
function matrixMeta(testInfo: { project: { metadata?: Record<string, unknown> } }): MatrixMeta {
  const meta = testInfo.project.metadata?.matrix as MatrixMeta | undefined
  if (!meta) throw new Error('missing matrix project metadata')
  return meta
}
function favoriteItem(id: string) {
  return {
    article_id: id,
    favorited_at: '2026-12-29T01:00:00Z',
    title: `收藏公告 ${id}`,
    source: 'prov-sci-tech',
    url: `https://example.invalid/articles/${id}`,
    published_at: '2026-12-29 09:00:00',
    published_at_utc: '2026-12-29T01:00:00Z',
    category: 'project_application',
    category_confidence: 0.9,
    content_length: 500,
  }
}

test.describe('[WP7-STATE] 状态稿截图（loading/empty/error/partial/forbidden/truncated/dialog）', () => {
  test('[WP7-STATE] 各关键页面状态截图与运行时元数据', async ({ page }, testInfo) => {
    test.setTimeout(180_000)
    const meta = matrixMeta(testInfo)
    const cellDir = resolve(EVIDENCE_ROOT, testInfo.project.name)
    mkdirSync(cellDir, { recursive: true })
    const captures: {
      name: string
      file: string
      viewport: MatrixMeta['viewport']
      dpr: number
      zoom: string
    }[] = []
    async function capture(name: string): Promise<void> {
      const file = resolve(cellDir, `${name}.png`)
      const buffer = await page.screenshot({ path: file, animations: 'disabled' })
      expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
      captures.push({
        name,
        file: `e2e/evidence/wp7-states/${testInfo.project.name}/${name}.png`,
        viewport: meta.viewport,
        dpr: meta.deviceScaleFactor,
        zoom: meta.zoom,
      })
    }
    const api = await mockApi(page)
    // Home 状态控制
    let homeMode: 'loading' | 'ok' | 'partial' | 'error' = 'loading'
    const today = daysAgo(0)
    api.onGet(/^\/api\/v1\/articles$/, (call) => {
      if (homeMode === 'error') return errorResponse(400, '公告列表异常')
      const body = json(
        [
          articleItem({
            article_id: 'a1',
            title: '今日公告',
            published_at: `${today} 09:00:00`,
            value_score: 0.9,
            value_band: 'high',
          }),
        ],
        listMeta(1, Number(call.query.get('limit') ?? 100), 0),
      )
      return homeMode === 'loading' ? { delayMs: 2500, ...body } : body
    })
    api.onGet(/^\/api\/v1\/categories$/, () =>
      homeMode === 'error' ? errorResponse(400, '分类异常') : json(CATEGORIES),
    )
    api.onGet(/^\/api\/v1\/categories\/stats$/, () =>
      homeMode === 'error' ? errorResponse(400, '统计异常') : json(CATEGORY_STATS),
    )
    api.onGet(/^\/api\/v1\/recommendations$/, () => {
      if (homeMode === 'error') return errorResponse(400, '推荐异常')
      if (homeMode === 'partial') return errorResponse(400, '推荐服务异常')
      return json(
        [
          recommendationItem({ article_id: 'rec-1', title: '推荐公告一' }),
          recommendationItem({ article_id: 'rec-2', title: '推荐公告二' }),
        ],
        { total: 2, limit: 10, personalized: true },
      )
    })
    api.onGet(/^\/api\/v1\/todos$/, () =>
      homeMode === 'error' ? errorResponse(400, '待办异常') : json([todoItem(1)], { total: 1 }),
    )
    // Profile 状态控制
    let profileMode: 'partial' | 'empty' | 'forbidden' = 'partial'
    api.onGet(/^\/api\/v1\/me\/favorites$/, () => {
      if (profileMode === 'forbidden') return errorResponse(403, '当前账号无权查看收藏')
      if (profileMode === 'empty') return json([], { total: 0, count: 0, limit: 20, offset: 0 })
      return json([favoriteItem('f1'), favoriteItem('f2')], {
        total: 2,
        count: 2,
        limit: 20,
        offset: 0,
      })
    })
    api.onGet(/^\/api\/v1\/me\/history$/, () =>
      json([], { total: 0, count: 0, limit: 20, offset: 0 }),
    )
    api.on('DELETE', /^\/api\/v1\/me\/favorites\/[^/]+$/, (call) => {
      const id = call.path.split('/').pop() ?? ''
      return id === 'f1'
        ? json({ article_id: id, favorite: false, removed: true })
        : json({ article_id: id, favorite: false, removed: false })
    })
    // Jobs / Search / Article
    api.onGet(/^\/api\/v1\/jobs\/job-403$/, () =>
      errorResponse(403, '当前账号无权查看该作业', { error: { code: 'job_forbidden' } }),
    )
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
              items: [
                searchItem({ article_id: 's1', title: '语义结果一' }),
                searchItem({ article_id: 's2', title: '语义结果二' }),
              ],
            },
          ]),
          semantic: { reranked: true },
        }),
        { search_history_id: null },
      ),
    )
    const sections = Array.from(
      { length: 4 },
      (_, index) =>
        `<h2>第 ${index + 1} 节 申报说明</h2><p>${'正文内容，用于展示目录与高亮。'.repeat(40)}</p>`,
    ).join('')
    api.onGet(/^\/api\/v1\/articles\/art-state$/, () =>
      json(
        articleDetail({
          article_id: 'art-state',
          body_html: sections,
          extractions: { project_application: {} },
        }),
      ),
    )
    api.onGet(/^\/api\/v1\/articles\/art-state\/checklist$/, () => json(checklist('art-state')))

    await page.emulateMedia({ reducedMotion: 'reduce' })
    // 1. Home loading（公告慢，推荐/待办局部可用 + 卡片骨架）
    homeMode = 'loading'
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.cards__skeleton').first()).toBeVisible()
    await expect(page.locator('.rec__item').first()).toBeVisible()
    await capture('01-home-loading')
    await expect(page.locator('.cards__skeleton')).toHaveCount(0, { timeout: 8000 })
    // 2. Home partial（刷新失败保留旧数据）
    homeMode = 'partial'
    await page.getByRole('button', { name: '刷新数据' }).click()
    await expect(page.locator('.rec .block-stale')).toBeVisible()
    await capture('02-home-partial-stale')
    // 3. Home error（全部失败：占位 + 汇总，不渲染成 0）
    homeMode = 'error'
    await page.goto('/')
    await expect(page.locator('.el-alert__title')).toContainText('部分数据加载失败')
    await expect(page.locator('.cards__placeholder').first()).toBeVisible()
    await capture('03-home-error')
    // 4. Profile partial（removed=false 失败项）
    profileMode = 'partial'
    await page.goto('/profile')
    await expect(page.locator('.list')).toContainText('收藏公告 f1')
    await page.locator('.panel__toolbar .el-checkbox').click()
    await page.getByRole('button', { name: /批量取消收藏/ }).click()
    await page.getByRole('button', { name: '确认取消', exact: true }).click()
    await expect(page.locator('.failed-ops')).toBeVisible()
    await capture('04-profile-partial-failed')
    // 5. Profile empty
    profileMode = 'empty'
    await page.goto('/profile')
    await expect(page.getByText('还没有收藏任何公告')).toBeVisible()
    await capture('05-profile-empty')
    // 6. Profile forbidden
    profileMode = 'forbidden'
    await page.goto('/profile')
    await expect(page.locator('.panel[data-state="forbidden"]')).toBeVisible()
    await capture('06-profile-forbidden')
    // 7. Jobs forbidden
    await loginAs(page, ADMIN, '/jobs?id=job-403')
    await expect(page.locator('.jobs__card')).toHaveAttribute('data-state', 'forbidden')
    await capture('07-jobs-forbidden')
    // 8. Search semantic truncated
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect(page.locator('.status')).toContainText('共找到至少 240 条结果')
    await capture('08-search-truncated')
    // 9. Article long TOC + active highlight
    await page.goto('/article/art-state')
    await expect(page.locator('.toc__item')).toHaveCount(4)
    await page.locator('.toc__item').nth(1).click()
    await expect(page.locator('.toc__item--active')).toContainText('第 2 节')
    await capture('09-article-toc')
    // 10. Article dialog open
    await page.locator('.checklist__trigger').click()
    await expect(page.locator('.el-dialog')).toBeVisible()
    await page.waitForTimeout(250)
    await capture('10-article-dialog')
    writeFileSync(
      resolve(cellDir, 'runtime.json'),
      JSON.stringify(
        { project: testInfo.project.name, meta, generatedAt: new Date().toISOString(), captures },
        null,
        2,
      ),
    )
  })
})
