import { test, expect } from './support/test'
import type { Page } from '@playwright/test'
import { mockApi, json, errorResponse, type MockApi } from './support/mock-api'
import { loginAs } from './support/actions'
import {
  USER_A,
  CATEGORIES,
  CATEGORY_STATS,
  articleItem,
  listMeta,
  recommendationItem,
  todoItem,
  daysAgo,
} from './support/data'

function atDay(offset: number): string {
  return `${daysAgo(offset)} 09:00:00`
}

async function cardValueText(page: Page, index: number): Promise<string> {
  return (await page.locator('.cards__item').nth(index).locator('.cards__value').innerText())
    .replace(/\s+/g, '')
    .trim()
}

interface HomeOptions {
  items?: ReturnType<typeof articleItem>[]
  recs?: ReturnType<typeof recommendationItem>[]
  personalized?: boolean
  todos?: ReturnType<typeof todoItem>[]
  todoTotal?: number
  delayArticlesMs?: number
  categories?: typeof CATEGORIES
  stats?: typeof CATEGORY_STATS
}

function installHome(api: MockApi, options: HomeOptions = {}): void {
  const items = options.items ?? []
  const recs = options.recs ?? []
  const todos = options.todos ?? []
  api.onGet(/^\/api\/v1\/articles$/, (call) => {
    const limit = Number(call.query.get('limit') ?? 100)
    return {
      ...(options.delayArticlesMs ? { delayMs: options.delayArticlesMs } : {}),
      ...json(items, listMeta(items.length, limit, 0)),
    }
  })
  api.onGet(/^\/api\/v1\/categories$/, () => json(options.categories ?? CATEGORIES))
  api.onGet(/^\/api\/v1\/categories\/stats$/, () => json(options.stats ?? CATEGORY_STATS))
  api.onGet(/^\/api\/v1\/recommendations$/, (call) =>
    json(recs, {
      total: recs.length,
      limit: Number(call.query.get('limit') ?? 10),
      personalized: options.personalized === true,
    }),
  )
  api.onGet(/^\/api\/v1\/todos$/, () => json(todos, { total: options.todoTotal ?? todos.length }))
}

test.describe('C 首页', () => {
  test('[C01] 首页首次加载：骨架占位后渲染 5 个数据块，卡片数值正确', async ({ page }) => {
    const api = await mockApi(page)
    const items = [
      articleItem({
        article_id: 'a1',
        title: '今日高价值公告',
        published_at: atDay(0),
        value_score: 0.9,
        value_band: 'high',
      }),
      articleItem({
        article_id: 'a2',
        title: '今日普通公告',
        published_at: atDay(0),
        value_score: 0.5,
        value_band: 'medium',
        value_score: 0.5,
      }),
      articleItem({
        article_id: 'a3',
        title: '昨日高价值公告',
        published_at: atDay(1),
        value_score: 0.85,
        value_band: null,
      }),
    ]
    items[1].value_score = 0.5
    items[1].value_band = 'medium'
    const recs = Array.from({ length: 10 }, (_, index) =>
      recommendationItem({ article_id: `rec-${index + 1}`, title: `推荐公告 ${index + 1}` }),
    )
    const todos = Array.from({ length: 5 }, (_, index) => todoItem(index + 1))
    installHome(api, { items, recs, todos, todoTotal: 12, delayArticlesMs: 600 })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.skeleton').first()).toBeVisible()
    await expect(page.locator('.cards__item')).toHaveCount(3)
    await expect(page.locator('.skeleton')).toHaveCount(0, { timeout: 8000 })
    await expect(page.locator('.cards__item')).toHaveCount(3)
    expect(await cardValueText(page, 0)).toMatch(/^2篇$/)
    expect(await cardValueText(page, 1)).toMatch(/^2篇$/)
    expect(await cardValueText(page, 2)).toMatch(/^12项$/)
    await expect(page.locator('.rec__item')).toHaveCount(10)
    await expect(page.locator('.rec__hint')).toContainText('按内容质量与新鲜度排序')
    await expect(page.locator('.rec__hint')).toContainText('共 10 条')
    await expect(page.locator('.todo__item')).toHaveCount(5)
    await expect(page.locator('.dist__item')).toHaveCount(6)
    await expect(page.locator('.quick__item')).toHaveCount(4)
    await expect(page.locator('.home__refresh')).toContainText('数据更新于')
    await expect(page.locator('.el-alert')).toHaveCount(0)
  })

  test('[C02] 首页统计口径：今日新增取最新 100 篇当日；近 7 天含今天；空表显示 0/空态', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const items = [
      articleItem({
        article_id: 't1',
        published_at: atDay(0),
        value_score: 0.9,
        value_band: 'high',
      }),
      articleItem({
        article_id: 't2',
        published_at: atDay(0),
        value_score: 0.4,
        value_band: 'low',
      }),
      articleItem({
        article_id: 'd6',
        published_at: atDay(6),
        value_score: 0.9,
        value_band: 'high',
      }),
      articleItem({
        article_id: 'd7',
        published_at: atDay(7),
        value_score: 0.9,
        value_band: 'high',
      }),
      articleItem({
        article_id: 'old',
        published_at: atDay(30),
        value_score: 0.9,
        value_band: 'high',
      }),
    ]
    installHome(api, { items })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.cards__item')).toHaveCount(3)
    await expect.poll(async () => cardValueText(page, 0), { timeout: 8000 }).toBe('2篇')
    expect(await cardValueText(page, 1)).toBe('2篇')
    expect(await cardValueText(page, 2)).toBe('0项')
    // Empty table: all blocks succeed but contain nothing.
    installHome(api, { items: [], recs: [], todos: [], stats: [], categories: [] })
    await page.goto('/')
    await expect(page.getByText('暂无推荐内容')).toBeVisible()
    await expect(page.locator('.todo')).toHaveCount(0)
    await expect(page.locator('.dist')).toHaveCount(0)
    await expect(page.locator('.cards__item').nth(0).locator('.cards__value')).toContainText('0')
    await expect(page.locator('.cards__item').nth(1).locator('.cards__value')).toContainText('0')
    await expect(page.locator('.cards__item').nth(2).locator('.cards__value')).toContainText('0')
    await expect(page.locator('.el-alert')).toHaveCount(0)
    await expect(page.locator('.home__refresh')).toContainText('数据更新于')
  })

  test('[C03] 高价值统计优先 value_band=high，缺失回退显示分 ≥80（边界一致）', async ({ page }) => {
    const api = await mockApi(page)
    const items = [
      articleItem({
        article_id: 'band-high-lowscore',
        published_at: atDay(0),
        value_score: 0.5,
        value_band: 'high',
      }),
      articleItem({
        article_id: 'band-low-highscore',
        published_at: atDay(0),
        value_score: 0.95,
        value_band: 'low',
      }),
      articleItem({
        article_id: 'score-80',
        published_at: atDay(0),
        value_score: 0.8,
        value_band: null,
      }),
      articleItem({
        article_id: 'score-79',
        published_at: atDay(0),
        value_score: 0.79,
        value_band: null,
      }),
      articleItem({
        article_id: 'score-795',
        published_at: atDay(0),
        value_score: 0.795,
        value_band: null,
      }),
    ]
    installHome(api, { items })
    await loginAs(page, USER_A, '/')
    await expect.poll(async () => cardValueText(page, 0), { timeout: 8000 }).toBe('5篇')
    // band=high wins; band=low is excluded despite 95; 0.8 and 0.795->80 are high, 0.79 is low.
    expect(await cardValueText(page, 1)).toBe('3篇')
  })

  test('[C04] 待办卡片：总数来自 meta.total、明细 Top5、链接到项目申报分类', async ({ page }) => {
    const api = await mockApi(page)
    const todos = Array.from({ length: 5 }, (_, index) => todoItem(index + 1))
    installHome(api, { todos, todoTotal: 12 })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.todo__item')).toHaveCount(5)
    await expect(page.locator('.cards__item').nth(2).locator('.cards__value')).toContainText('12')
    const todoReq = api.last('GET', /^\/api\/v1\/todos$/)
    expect(todoReq?.query.limit?.[0]).toBe('5')
    const firstTodo = page.locator('.todo__link').first()
    await expect(firstTodo).toHaveAttribute('href', '/article/todo-1')
    await expect(firstTodo).toContainText('待办申报事项 1')
    await expect(firstTodo).toContainText('剩 1 天')
    const pendingCard = page.locator('.cards__item').nth(2).locator('.cards__link')
    await expect(pendingCard).toHaveAttribute('href', '/category?cat=project_application')
    await pendingCard.click()
    await page.waitForURL((url) => url.pathname === '/category')
    expect(new URL(page.url()).searchParams.get('cat')).toBe('project_application')
  })

  test('[C05] 推荐 Top10：请求 limit=10；个性化/匿名文案与 personalized 一致', async ({ page }) => {
    const api = await mockApi(page)
    const recs = Array.from({ length: 10 }, (_, index) =>
      recommendationItem({ article_id: `rec-${index + 1}`, title: `推荐公告 ${index + 1}` }),
    )
    const options: HomeOptions = { recs, personalized: true }
    installHome(api, options)
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.rec__item')).toHaveCount(10)
    await expect(page.locator('.rec__hint')).toContainText('按你的关注领域、收藏与浏览记录排序')
    await expect(page.locator('.rec__hint')).toContainText('共 10 条')
    expect(api.last('GET', /^\/api\/v1\/recommendations$/)?.query.limit?.[0]).toBe('10')
    options.personalized = false
    await page.reload()
    await expect(page.locator('.rec__hint')).toContainText('按内容质量与新鲜度排序')
    await expect(page.locator('.rec__item')).toHaveCount(10)
    await expect(page.locator('.rec__item').first()).toContainText('推荐公告 1')
  })

  test('[C06] 分块降级：仅推荐失败其余正常；公告失败时对应卡片占位而非 0', async ({ page }) => {
    const api = await mockApi(page)
    const items = [
      articleItem({
        article_id: 'a1',
        published_at: atDay(0),
        value_score: 0.9,
        value_band: 'high',
      }),
    ]
    installHome(api, { items, todos: [todoItem(1)], todoTotal: 3 })
    api.onGet(/^\/api\/v1\/recommendations$/, () => errorResponse(400, '推荐服务异常'))
    await loginAs(page, USER_A, '/')
    await expect.poll(async () => cardValueText(page, 0), { timeout: 8000 }).toBe('1篇')
    await expect(page.locator('.el-alert__title')).toHaveText('部分数据加载失败：推荐')
    await expect(page.locator('.rec')).toContainText('推荐内容加载失败')
    await expect(page.locator('.todo__item')).toHaveCount(1)
    await expect(page.locator('.dist__item')).toHaveCount(6)
    expect(await cardValueText(page, 2)).toBe('3项')
    // Now fail the announcement list instead; numbers must be placeholders, not 0.
    api.onGet(/^\/api\/v1\/recommendations$/, () =>
      json([recommendationItem({ title: '恢复后的推荐' })], {
        total: 1,
        limit: 10,
        personalized: false,
      }),
    )
    api.onGet(/^\/api\/v1\/articles$/, () => errorResponse(400, '公告列表异常'))
    await page.goto('/')
    await expect(page.locator('.el-alert__title')).toHaveText('部分数据加载失败：公告列表')
    await expect(page.locator('.cards__item').nth(0).locator('.cards__placeholder')).toHaveText('—')
    await expect(page.locator('.cards__item').nth(1).locator('.cards__placeholder')).toHaveText('—')
    expect(await cardValueText(page, 2)).toBe('3项')
    await expect(page.locator('.rec__item')).toHaveCount(1)
    await expect(page.locator('.rec__item')).toContainText('恢复后的推荐')
  })

  test('[C07] 全部接口失败：显示错误、不刷新更新时间，下一轮自动刷新恢复', async ({ page }) => {
    const api = await mockApi(page)
    let fail = true
    api.onGet(/^\/api\/v1\/articles$/, (call) => {
      if (fail) return errorResponse(400, '公告列表异常')
      return json(
        // 与 page.clock 固定的 2026-12-31 10:00（+08:00）对齐，避免跨年后 Node 真实日期与页面时钟不一致
        [
          articleItem({
            article_id: 'a1',
            published_at: '2026-12-31 09:00:00',
            value_score: 0.9,
            value_band: 'high',
          }),
        ],
        listMeta(1, Number(call.query.get('limit') ?? 100), 0),
      )
    })
    api.onGet(/^\/api\/v1\/categories$/, () =>
      fail ? errorResponse(400, '分类异常') : json(CATEGORIES),
    )
    api.onGet(/^\/api\/v1\/categories\/stats$/, () =>
      fail ? errorResponse(400, '统计异常') : json(CATEGORY_STATS),
    )
    api.onGet(/^\/api\/v1\/recommendations$/, () =>
      fail
        ? errorResponse(400, '推荐异常')
        : json([recommendationItem({ title: '恢复后的推荐' })], {
            total: 1,
            limit: 10,
            personalized: false,
          }),
    )
    api.onGet(/^\/api\/v1\/todos$/, () =>
      fail ? errorResponse(400, '待办异常') : json([todoItem(1)], { total: 1 }),
    )
    await page.clock.install({ time: new Date('2026-12-31T10:00:00+08:00') })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.el-alert__title')).toHaveText(
      '部分数据加载失败：公告列表、推荐、待办、分类分布',
    )
    await expect(page.locator('.home__refresh')).toHaveCount(0)
    await expect(page.locator('.cards__placeholder')).toHaveCount(3)
    await expect(page.locator('.rec')).toContainText('推荐内容加载失败')
    fail = false
    await page.clock.fastForward(300_000)
    await expect.poll(async () => cardValueText(page, 0), { timeout: 8000 }).toBe('1篇')
    await expect(page.locator('.el-alert')).toHaveCount(0)
    await expect(page.locator('.home__refresh')).toContainText('数据更新于')
    await expect(page.locator('.rec__item')).toContainText('恢复后的推荐')
    await expect(page.locator('.todo__item')).toHaveCount(1)
  })

  test('[C08] 5 分钟自动刷新：到时触发新一轮请求，卸载后不再请求', async ({ page }) => {
    const api = await mockApi(page)
    installHome(api, {
      items: [articleItem({ article_id: 'a1', published_at: '2026-12-31 09:00:00' })],
    })
    await page.clock.install({ time: new Date('2026-12-31T10:00:00+08:00') })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.cards__item')).toHaveCount(3)
    const homeArticleCalls = () =>
      api.calls('GET', /^\/api\/v1\/articles$/).filter((item) => item.query.limit?.[0] === '100')
        .length
    await expect.poll(homeArticleCalls).toBe(1)
    await page.clock.fastForward(200_000)
    await page.waitForTimeout(150)
    expect(homeArticleCalls()).toBe(1)
    await page.clock.fastForward(100_000)
    await expect.poll(homeArticleCalls).toBe(2)
    await page.locator('.side__link', { hasText: '个人中心' }).click()
    await page.waitForURL((url) => url.pathname === '/profile')
    const afterLeave = homeArticleCalls()
    await page.clock.fastForward(300_000)
    await page.waitForTimeout(200)
    expect(homeArticleCalls()).toBe(afterLeave)
  })

  test('[C09] 首页并发/竞态：刷新不重叠，旧慢响应不覆盖新数据', async ({ page }) => {
    const api = await mockApi(page)
    let mode: 'initial' | 'slow-old' | 'new-fast' = 'initial'
    let calls = 0
    api.onGet(/^\/api\/v1\/articles$/, (call) => {
      if (call.query.get('limit') !== '100') {
        return json([], listMeta(0, 10, 0))
      }
      calls += 1
      if (mode === 'initial') {
        return json(
          [articleItem({ article_id: 'a1', title: '初始公告', published_at: atDay(0) })],
          listMeta(1, 100, 0),
        )
      }
      if (mode === 'slow-old') {
        return {
          delayMs: 4000,
          ...json(
            [articleItem({ article_id: 'old', title: '旧慢公告', published_at: atDay(0) })],
            listMeta(1, 100, 0),
          ),
        }
      }
      return json(
        [articleItem({ article_id: 'new', title: '新快公告', published_at: atDay(0) })],
        listMeta(1, 100, 0),
      )
    })
    api.onGet(/^\/api\/v1\/categories$/, () => json(CATEGORIES))
    api.onGet(/^\/api\/v1\/categories\/stats$/, () => json(CATEGORY_STATS))
    api.onGet(/^\/api\/v1\/recommendations$/, () =>
      json(
        [
          recommendationItem({
            article_id: 'rec-1',
            title: mode === 'slow-old' ? '旧慢推荐' : '新快推荐',
          }),
        ],
        { total: 1, limit: 10, personalized: false },
      ),
    )
    api.onGet(/^\/api\/v1\/todos$/, () => json([], { total: 0 }))
    // Speed up only HomeView's 5-minute auto-refresh timer to 800ms; axios timeouts stay real.
    await page.addInitScript(() => {
      const realSetInterval = window.setInterval.bind(window)
      window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
        realSetInterval(
          handler,
          timeout === 300_000 ? 800 : timeout,
          ...args,
        )) as typeof window.setInterval
      // 首页自动刷新改为按服务端等待可重排的 setTimeout：同样加速 5 分钟定时器
      const realSetTimeout = window.setTimeout.bind(window)
      window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
        realSetTimeout(
          handler,
          timeout === 300_000 ? 800 : timeout,
          ...args,
        )) as typeof window.setTimeout
    })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.rec__item')).toContainText('新快推荐')
    await expect.poll(() => calls).toBe(1)
    // Auto refresh #1 is slow. Ticks while it is in flight must not overlap.
    mode = 'slow-old'
    await expect.poll(() => calls, { timeout: 3000 }).toBe(2)
    await page.waitForTimeout(1600)
    expect(calls).toBe(2)
    await expect(page.locator('.rec__item')).toContainText('旧慢推荐', { timeout: 8000 })
    expect(calls).toBe(2)
    // Trigger another slow refresh, leave the page while it is in flight, come back with fast data.
    // 区块级渐进加载后，「旧慢推荐」先于慢公告出现；下一轮自动刷新要等慢公告结束，放宽等待窗口
    await expect.poll(() => calls, { timeout: 8000 }).toBe(3)
    await page.locator('.side__link', { hasText: '个人中心' }).click()
    await page.waitForURL((url) => url.pathname === '/profile')
    mode = 'new-fast'
    await page.locator('.side__link', { hasText: '首页' }).click()
    await page.waitForURL((url) => url.pathname === '/')
    await expect(page.locator('.rec__item')).toContainText('新快推荐')
    await page.waitForTimeout(4300)
    await expect(page.locator('.rec__item')).toContainText('新快推荐')
    await expect(page.locator('.rec__item')).not.toContainText('旧慢推荐')
  })
  test('[C10] 首页空数据：各块空态可读、无 JS 异常', async ({ page }) => {
    const api = await mockApi(page)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    installHome(api, { items: [], recs: [], todos: [], stats: [], categories: [] })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    await expect(page.locator('.cards__item')).toHaveCount(3)
    for (const index of [0, 1, 2]) {
      await expect(page.locator('.cards__item').nth(index).locator('.cards__value')).toContainText(
        '0',
      )
    }
    await expect(page.getByText('暂无推荐内容')).toBeVisible()
    await expect(page.locator('.todo')).toHaveCount(0)
    await expect(page.locator('.dist')).toHaveCount(0)
    await expect(page.locator('.el-alert')).toHaveCount(0)
    await expect(page.locator('.home__refresh')).toContainText('数据更新于')
    expect(errors).toEqual([])
    expect(api.externalRequests).toEqual([])
  })
})
