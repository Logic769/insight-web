import { test, expect } from './support/test'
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

function favoriteItem(id: string, index = 1) {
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
    content_length: 500 + index,
  }
}

function historyItem(id: string) {
  return {
    article_id: id,
    viewed_at: '2026-12-30T01:00:00Z',
    title: `历史公告 ${id}`,
    source: 'prov-sci-tech',
    url: `https://example.invalid/articles/${id}`,
    published_at: '2026-12-29 09:00:00',
    published_at_utc: '2026-12-29T01:00:00Z',
    category: 'industry_policy',
    category_confidence: 0.8,
    content_length: 800,
  }
}

test.describe('WP7 P0 用户操作契约（mock 契约 E2E，不触真实后端）', () => {
  test('[WP7-P1] 收藏批量取消：确认、removed=false 不扣总数、部分失败汇总与失败项单独重试', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let items = [favoriteItem('f1'), favoriteItem('f2'), favoriteItem('f3')]
    let total = 23
    const modes = new Map<string, 'ok' | 'false' | 'fail'>([
      ['f1', 'ok'],
      ['f2', 'fail'],
      ['f3', 'false'],
    ])
    api.onGet(/^\/api\/v1\/me\/favorites$/, (call) =>
      json(items, {
        total,
        count: items.length,
        limit: Number(call.query.get('limit') ?? 20),
        offset: Number(call.query.get('offset') ?? 0),
      }),
    )
    api.on('DELETE', /^\/api\/v1\/me\/favorites\/[^/]+$/, (call) => {
      const id = call.path.split('/').pop() ?? ''
      const mode = modes.get(id) ?? 'ok'
      if (mode === 'fail') return errorResponse(500, '取消失败', { error: { retryable: false } })
      if (mode === 'false') return json({ article_id: id, favorite: false, removed: false })
      items = items.filter((item) => item.article_id !== id)
      total -= 1
      return json({ article_id: id, favorite: false, removed: true })
    })
    api.onPost(/^\/api\/v1\/me\/favorites\/batch-delete$/, (call) => {
      const body = (call.body ?? {}) as { article_ids?: string[] }
      const ids = Array.isArray(body.article_ids) ? body.article_ids : []
      expect(call.headers['idempotency-key']).toBeTruthy()
      const results = ids.map((id) => {
        if (id === 'f1') {
          items = items.filter((item) => item.article_id !== id)
          total -= 1
          return {
            article_id: id,
            status: 'removed',
            removed: true,
            removed_count: 1,
            code: null,
            retryable: false,
          }
        }
        return {
          article_id: id,
          status: 'failed',
          removed: false,
          removed_count: 0,
          code: id === 'f3' ? 'not_favorited' : 'db_busy',
          retryable: true,
        }
      })
      return json(
        {
          requested_count: ids.length,
          unique_count: results.length,
          removed_count: 1,
          not_removed_count: results.length - 1,
          failed_count: results.length - 1,
          favorite_total: total,
          idempotent_replay: false,
          results,
        },
        { favorite_total: total, count: results.length },
      )
    })
    await loginAs(page, USER_A, '/profile')
    await expect(page.locator('.profile')).toContainText('共 23 条')
    await expect(page.locator('.panel__toolbar')).toContainText(
      '全选当前页（本页 3 条 / 共 23 条，不会选择其它页）',
    )
    await page.locator('.panel__toolbar .el-checkbox').click()
    await page.getByRole('button', { name: /批量取消收藏/ }).click()
    await expect(page.locator('.confirm-text')).toContainText('确认取消收藏选中的 3 条')
    await page.getByRole('button', { name: '确认取消', exact: true }).click()
    await expect(page.locator('.op-result')).toContainText('实际删除 1 / 未删除 2')
    await expect(page.locator('.profile')).toContainText('共 22 条')
    await expect(page.locator('.failed-ops')).toContainText('以下 2 条未能取消')
    await expect(page.locator('.failed-ops')).toContainText('未确认移除')
    await expect(page.locator('.list')).not.toContainText('收藏公告 f1')
    await expect(page.locator('.list')).toContainText('收藏公告 f2')
    await expect(page.locator('.list')).toContainText('收藏公告 f3')
    // 单独重试失败项之一：成功扣减，剩余失败仍保留并提示
    modes.set('f2', 'ok')
    await page
      .locator('.failed-ops__item', { hasText: '收藏公告 f2' })
      .getByRole('button', { name: '重试' })
      .click()
    await expect(page.locator('.op-result')).toContainText('成功 1 / 失败 1')
    await expect(page.locator('.profile')).toContainText('共 21 条')
    await expect(page.locator('.list')).not.toContainText('收藏公告 f2')
    // 重试 removed=false 项：仍不扣总数、不移除，明确提示未确认移除
    await page
      .locator('.failed-ops__item', { hasText: '收藏公告 f3' })
      .getByRole('button', { name: '重试' })
      .click()
    await expect(page.locator('.op-result')).toContainText('成功 0 / 失败 1')
    await expect(page.locator('.profile')).toContainText('共 21 条')
    await expect(page.locator('.list')).toContainText('收藏公告 f3')
  })

  test('[WP7-P2] 删除末页最后一条回退有效页；刷新失败保留旧数据并提示', async ({ page }) => {
    const api = await mockApi(page)
    const all = Array.from({ length: 21 }, (_, index) => favoriteItem(`f${index + 1}`, index))
    let deleted = false
    let failOffset: number | null = null
    api.onGet(/^\/api\/v1\/me\/favorites$/, (call) => {
      const offset = Number(call.query.get('offset') ?? 0)
      const limit = Number(call.query.get('limit') ?? 20)
      if (failOffset === offset)
        return errorResponse(500, '收藏刷新失败', { error: { retryable: false } })
      if (offset === 20)
        return json(deleted ? [] : [all[20]], {
          total: deleted ? 20 : 21,
          count: deleted ? 0 : 1,
          limit,
          offset,
        })
      return json(all.slice(0, 20), { total: deleted ? 20 : 21, count: 20, limit, offset: 0 })
    })
    api.on('DELETE', /^\/api\/v1\/me\/favorites\/f21$/, () => {
      deleted = true
      return json({ article_id: 'f21', favorite: false, removed: true })
    })
    await loginAs(page, USER_A, '/profile')
    await expect(page.locator('.profile')).toContainText('共 21 条')
    // 切页刷新失败：保留旧的当前页数据并提示「更新失败，显示上次结果」，页码回到旧数据所属页
    failOffset = 20
    await page.locator('.el-pager li.number', { hasText: '2' }).click()
    await expect(page.locator('.panel[data-state="partial"]')).toBeVisible()
    await expect(page.locator('.list')).toContainText('收藏公告 f1')
    await expect(page.locator('.profile')).toContainText('更新失败，显示上次结果')
    await expect(page.locator('.profile')).toContainText('收藏刷新失败')
    await expect(page.locator('.profile')).not.toContainText('还没有收藏任何公告')
    await expect(page.locator('.el-pager li.number.is-active')).toHaveText('1')
    // 恢复后重试第 2 页，删除末页最后一条 → 回退到有效第 1 页并重取
    failOffset = null
    await page.locator('.el-pager li.number', { hasText: '2' }).click()
    await expect(page.locator('.list')).toContainText('收藏公告 f21')
    await page
      .locator('.list__item', { hasText: '收藏公告 f21' })
      .getByRole('button', { name: /取消收藏/ })
      .click()
    await expect(page.locator('.op-result')).toContainText('成功 1 / 失败 0')
    await expect(page.locator('.list')).toContainText('收藏公告 f1')
    await expect(page.locator('.list')).not.toContainText('收藏公告 f21')
    await expect(page.locator('.profile')).toContainText('共 20 条')
    await expect(page.locator('.pager__summary')).toContainText('第 1 / 1 页')
  })

  test('[WP7-P3] 浏览历史清空需二次确认；取消不请求，确认后清空', async ({ page }) => {
    const api = await mockApi(page)
    let cleared = false
    api.onGet(/^\/api\/v1\/me\/history$/, () => {
      const items = cleared ? [] : [historyItem('h1')]
      return json(items, { total: items.length, count: items.length, limit: 20, offset: 0 })
    })
    api.on('DELETE', /^\/api\/v1\/me\/history$/, () => {
      cleared = true
      return { status: 204, body: undefined }
    })
    await loginAs(page, USER_A, '/profile?tab=history')
    await expect(page.locator('.list')).toContainText('历史公告 h1')
    await page.getByRole('button', { name: '清空历史' }).click()
    await expect(page.locator('.confirm-text')).toContainText(
      '确认清空全部浏览历史？该操作不可撤销。',
    )
    await expect(page.getByRole('button', { name: '取消', exact: true })).toBeVisible()
    await page.getByRole('button', { name: '取消', exact: true }).click()
    await expect(page.locator('.list')).toContainText('历史公告 h1')
    await page.getByRole('button', { name: '清空历史' }).click()
    await page.getByRole('button', { name: '确认清空', exact: true }).click()
    await expect(page.locator('.history')).toHaveCount(0)
    await expect(page.getByText('还没有浏览记录')).toBeVisible()
    expect(api.count('DELETE', /^\/api\/v1\/me\/history$/)).toBe(1)
  })
})

test.describe('WP7 首页区块状态与局部重试', () => {
  test('[WP7-H1] 公告慢时推荐/待办先可用；刷新保留旧数据并可单块重试', async ({ page }) => {
    const api = await mockApi(page)
    let recFail = false
    let recDelay = 0
    let articleDelay = 1200
    let recVersion = 1
    const today = daysAgo(0)
    api.onGet(/^\/api\/v1\/articles$/, (call) => {
      const limit = Number(call.query.get('limit') ?? 100)
      return {
        ...(articleDelay ? { delayMs: articleDelay } : {}),
        ...json(
          [
            articleItem({
              article_id: 'a1',
              title: '今日公告',
              published_at: `${today} 09:00:00`,
              value_score: 0.9,
              value_band: 'high',
            }),
          ],
          listMeta(1, limit, 0),
        ),
      }
    })
    api.onGet(/^\/api\/v1\/categories$/, () => json(CATEGORIES))
    api.onGet(/^\/api\/v1\/categories\/stats$/, () => json(CATEGORY_STATS))
    api.onGet(/^\/api\/v1\/recommendations$/, (call) => {
      if (recFail) return errorResponse(400, '推荐服务异常')
      return {
        ...(recDelay ? { delayMs: recDelay } : {}),
        ...json(
          [recommendationItem({ article_id: 'rec-1', title: `推荐公告 第${recVersion}版` })],
          {
            total: 1,
            limit: Number(call.query.get('limit') ?? 10),
            personalized: false,
          },
        ),
      }
    })
    api.onGet(/^\/api\/v1\/todos$/, () => json([todoItem(1)], { total: 1 }))
    await loginAs(page, USER_A, '/')
    // 公告块仍在飞：推荐/待办已可用，卡片显示局部骨架
    await expect(page.locator('.rec__item')).toContainText('推荐公告 第1版')
    await expect(page.locator('.todo__item')).toHaveCount(1)
    await expect(page.locator('.cards__skeleton')).toHaveCount(2)
    await expect(page.locator('.cards__item').first()).toContainText('1', { timeout: 8000 })
    await expect(page.locator('.cards__skeleton')).toHaveCount(0)
    const articlesBefore = api.count('GET', /^\/api\/v1\/articles$/)
    const todosBefore = api.count('GET', /^\/api\/v1\/todos$/)
    // 单块刷新失败：保留旧推荐并提示「更新失败，显示上次结果」，汇总只报推荐
    recFail = true
    recDelay = 0
    articleDelay = 0
    await page.getByRole('button', { name: '刷新数据' }).click()
    await expect(page.locator('.rec')).toContainText('推荐公告 第1版')
    await expect(page.locator('.rec')).toContainText('更新失败，显示上次结果')
    await expect(page.locator('.rec')).toHaveAttribute('data-state', 'partial')
    // 有旧数据时只保留区块 stale 提示，不叠加顶部汇总告警
    await expect(page.locator('.el-alert')).toHaveCount(0)
    await expect(page.locator('.rec__item')).toHaveCount(1)
    // 单块重试：只重发推荐请求，不重跑公告/待办
    const articlesAfter = api.count('GET', /^\/api\/v1\/articles$/)
    const todosAfter = api.count('GET', /^\/api\/v1\/todos$/)
    recFail = false
    recVersion = 2
    await page.locator('.rec').getByRole('button', { name: '重试推荐' }).click()
    await expect(page.locator('.rec__item')).toContainText('推荐公告 第2版')
    await expect(page.locator('.rec')).not.toContainText('更新失败，显示上次结果')
    await expect(page.locator('.el-alert')).toHaveCount(0)
    expect(api.count('GET', /^\/api\/v1\/articles$/)).toBe(articlesAfter)
    expect(api.count('GET', /^\/api\/v1\/todos$/)).toBe(todosAfter)
    expect(articlesAfter).toBeGreaterThan(articlesBefore)
    expect(todosAfter).toBeGreaterThan(todosBefore)
    // 刷新期间保留旧推荐，直到新数据到达
    recVersion = 3
    recDelay = 900
    await page.getByRole('button', { name: '刷新数据' }).click()
    await expect(page.locator('.rec')).toContainText('正在刷新推荐…')
    await expect(page.locator('.rec__item')).toContainText('推荐公告 第2版')
    await expect(page.locator('.rec__item')).toContainText('推荐公告 第3版', { timeout: 5000 })
  })
})

test.describe('WP7 作业权限与下一步指引', () => {
  test('[WP7-J1] 403/400 停止轮询且不开放刷新；停止刷新不伪造服务端取消', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/jobs\/job-denied$/, () =>
      errorResponse(403, '当前账号无权查看该作业', { error: { code: 'job_denied' } }),
    )
    api.onGet(/^\/api\/v1\/jobs\/job-bad$/, () => errorResponse(400, '请求参数校验失败'))
    api.onGet(/^\/api\/v1\/jobs\/job-running$/, () =>
      json(
        jobFixture({
          id: 'job-running',
          status: 'running',
          progress: {
            total: 4,
            succeeded: 1,
            running: 1,
            queued: 2,
            retryable: 0,
            failed: 0,
            skipped: 0,
            percent: 25,
          },
        }),
      ),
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
    const forbiddenCalls = () => api.count('GET', /^\/api\/v1\/jobs\/job-denied$/)
    await loginAs(page, ADMIN, '/jobs?id=job-denied')
    await expect(page.locator('.jobs__note')).toContainText(
      '当前账号无权限查看该作业（已停止轮询）',
    )
    await expect(page.locator('.jobs__next')).toContainText('联系管理员')
    await expect(page.locator('.jobs__card')).toHaveAttribute('data-state', 'forbidden')
    const forbiddenRefresh = page.getByRole('button', { name: '立即刷新' })
    await expect(forbiddenRefresh).toBeDisabled()
    await page.waitForTimeout(1200)
    expect(forbiddenCalls()).toBe(1)
    // 400 不可重试：不再按网络错误重试 5 次
    const badCalls = () => api.count('GET', /^\/api\/v1\/jobs\/job-bad$/)
    await page.goto('/jobs?id=job-bad')
    await expect(page.locator('.jobs__note')).toContainText('作业状态请求被拒绝（已停止轮询）')
    await expect(page.locator('.jobs__next')).toContainText('检查作业 ID')
    await expect(page.getByRole('button', { name: '立即刷新' })).toBeDisabled()
    await page.waitForTimeout(1500)
    expect(badCalls()).toBe(1)
    // 停止刷新只停止客户端轮询：保留运行中状态，不出现「已取消」
    await page.goto('/jobs?id=job-running')
    await expect(page.locator('.jobs__card-head')).toContainText('运行中')
    await page.getByRole('button', { name: '停止刷新' }).click()
    await expect(page.locator('.el-alert').filter({ hasText: '自动刷新已暂停' })).toContainText(
      '已停止自动刷新，保留任务 ID',
    )
    await expect(page.locator('.jobs__card-head')).toContainText('运行中')
    await expect(page.locator('.jobs__card')).not.toContainText('已取消')
    await expect(page.getByRole('button', { name: '立即刷新' })).toBeEnabled()
    // hidden 暂停时给出下一步，并停止请求
    await page.getByRole('button', { name: '立即刷新' }).click()
    await expect(page.locator('.jobs__card-head')).toContainText('运行中')
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect(page.locator('.jobs__next')).toContainText('页面处于后台，已暂停自动刷新')
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    // 熔断排队给出下一步
    await page.goto('/jobs?id=job-circuit')
    await expect(page.locator('.jobs__card-head')).toContainText('已暂停')
    await expect(page.locator('.jobs__next')).toContainText('熔断冷却中')
    await expect(page.locator('.jobs__next')).toContainText('联系管理员')
  })
})

test.describe('WP7 详情目录、弹窗焦点与收藏事实', () => {
  test('[WP7-A1] 目录高亮（含窄屏滚动）与滚动跟随；收藏 removed=false 不翻转', async ({ page }) => {
    const api = await mockApi(page)
    const sections = Array.from(
      { length: 6 },
      (_, index) =>
        `<h2>第 ${index + 1} 节 申报说明</h2><p>${'这是很长的正文内容，用于确保页面可以滚动。'.repeat(30)}</p>`,
    ).join('')
    api.onGet(/^\/api\/v1\/articles\/art-toc$/, () =>
      json(
        articleDetail({
          article_id: 'art-toc',
          is_favorite: true,
          body_html: sections,
          content_length: 6000,
        }),
      ),
    )
    api.onGet(/^\/api\/v1\/articles\/art-toc\/checklist$/, () => json(checklist('art-toc')))
    let removeMode: 'false' | 'true' = 'false'
    api.on('DELETE', /^\/api\/v1\/me\/favorites\/art-toc$/, () => {
      if (removeMode === 'false')
        return json({ article_id: 'art-toc', favorite: false, removed: false })
      return json({ article_id: 'art-toc', favorite: false, removed: true })
    })
    api.onPost(/^\/api\/v1\/me\/favorites$/, () =>
      json({ article_id: 'art-toc', favorite: true, created: true }),
    )
    await page.setViewportSize({ width: 390, height: 844 })
    await loginAs(page, USER_A, '/article/art-toc')
    await expect(page.locator('.toc__item')).toHaveCount(6)
    await expect(page.locator('.toc__item').first()).toHaveClass(/toc__item--active/)
    await page.locator('.toc__item', { hasText: '第 3 节' }).click()
    await expect(page.locator('.toc__item--active')).toHaveCount(1)
    await expect(page.locator('.toc__item--active')).toContainText('第 3 节')
    await expect(page.locator('.toc__item--active')).toHaveAttribute('aria-current', 'location')
    // 窄屏无页面横向溢出；目录自身可横向滚动
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
    const tocScrollable = await page
      .locator('.toc')
      .evaluate((el) => el.scrollWidth >= el.clientWidth)
    expect(tocScrollable).toBe(true)
    // 滚动到第 5 节：高亮跟随
    await page.evaluate(() =>
      document.getElementById('section-5')?.scrollIntoView({ block: 'start' }),
    )
    await expect(page.locator('.toc__item--active')).toContainText('第 5 节', { timeout: 5000 })
    // 收藏：removed=false 不翻转状态
    const fav = page.locator('.head__actions button.btn')
    await expect(fav).toHaveAttribute('aria-pressed', 'true')
    await fav.click()
    await expect(page.locator('.card__error')).toContainText('取消收藏未生效')
    await expect(fav).toHaveAttribute('aria-pressed', 'true')
    removeMode = 'true'
    await fav.click()
    await expect(fav).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.card__error')).toHaveCount(0)
  })

  test('[WP7-A2] 清单弹窗：焦点陷阱、Esc 关闭并归还焦点', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/articles\/art-001$/, () =>
      json(
        articleDetail({
          extractions: {
            project_application: {
              program_name: {
                value: '重点研发计划',
                raw_text: '重点研发计划',
                confidence: 0.9,
                verified: true,
              },
            },
          },
        }),
      ),
    )
    api.onGet(/^\/api\/v1\/articles\/art-001\/checklist$/, () => json(checklist()))
    await loginAs(page, USER_A, '/article/art-001')
    const trigger = page.locator('.checklist__trigger')
    await expect(trigger).toBeVisible()
    await trigger.click()
    const dialog = page.locator('.el-dialog')
    await expect(dialog).toBeVisible()
    const focusInside = () =>
      page.evaluate(() =>
        Boolean(document.activeElement && document.activeElement.closest('.el-dialog')),
      )
    await expect.poll(focusInside).toBe(true)
    for (let index = 0; index < 6; index += 1) {
      await page.keyboard.press('Tab')
      expect(await focusInside()).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
  })
})

test.describe('WP7 搜索截断契约', () => {
  test('[WP7-S1] semantic / hybrid 截断：total 下界与模式说明', async ({ page }) => {
    const api = await mockApi(page)
    let mode: 'semantic' | 'hybrid' = 'semantic'
    api.onGet(/^\/api\/v1\/search$/, () =>
      json(
        searchPayload({
          query: '项目申报',
          mode,
          total: mode === 'semantic' ? 240 : 260,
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
    await loginAs(page, USER_A, '/search?q=项目申报')
    const status = page.locator('.status')
    await expect(status).toContainText('共找到至少 240 条结果')
    await expect(status).toContainText('当前展示前 2 条')
    await expect(status).toContainText('部分类别语义候选超过上限，结果可能不完整')
    await expect(status).toContainText('另有 1 篇无发布时间未计入')
    await expect(page.locator('.pager__summary')).toContainText('第 1 / 1 页')
    mode = 'hybrid'
    await page.goto('/search?q=2026年度项目申报')
    await expect(status).toContainText('共找到至少 260 条结果')
    await expect(status).toContainText('语义与关键词候选已达上限，结果可能不完整')
  })
})

test.describe('WP7 审查修复 E2E：竞态、只读权限态、公告独立重试、搜索/详情权限', () => {
  test('[WP7-P4] 删除与翻页竞态：新页 GET 已含扣减，DELETE 迟到不再重复扣总数', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const fav = (id: string) => ({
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
    })
    let page2Calls = 0
    api.onGet(/^\/api\/v1\/me\/favorites$/, (call) => {
      const limit = Number(call.query.get('limit') ?? 20)
      const offset = Number(call.query.get('offset') ?? 0)
      if (offset === 0)
        return json([fav('f1'), fav('f2')], { total: 41, count: 2, limit, offset: 0 })
      page2Calls += 1
      return json([fav('f21')], { total: 40, count: 1, limit, offset: 20 })
    })
    let releaseDelete: (() => void) | null = null
    api.on(
      'DELETE',
      /^\/api\/v1\/me\/favorites\/f1$/,
      () =>
        new Promise((resolve) => {
          releaseDelete = () => resolve(json({ article_id: 'f1', favorite: false, removed: true }))
        }),
    )
    await loginAs(page, USER_A, '/profile')
    await expect(page.locator('.profile')).toContainText('共 41 条')
    await page
      .locator('.list__item', { hasText: '收藏公告 f1' })
      .getByRole('button', { name: /取消收藏/ })
      .click()
    await expect(
      page.locator('.list__item', { hasText: '收藏公告 f1' }).locator('button'),
    ).toContainText('取消中…')
    // 删除仍在途时翻到第 2 页：该页响应已按服务端事实 total=40
    await page.locator('.el-pager li.number', { hasText: '2' }).click()
    await expect(page.locator('.list')).toContainText('收藏公告 f21')
    await expect(page.locator('.profile')).toContainText('共 40 条')
    await expect.poll(() => (releaseDelete ? 1 : 0)).toBe(1)
    releaseDelete!()
    await expect(page.locator('.op-result')).toContainText('成功 1 / 失败 0')
    await expect(page.locator('.profile')).toContainText('共 40 条')
    await expect(page.locator('.profile')).not.toContainText('共 39 条')
    await expect(page.locator('.list')).toContainText('收藏公告 f21')
    await expect.poll(() => page2Calls).toBeGreaterThanOrEqual(2)
  })

  test('[WP7-P5] 已加载收藏后翻页遇 403：旧数据只读、无工具栏/分页/可点取消', async ({ page }) => {
    const api = await mockApi(page)
    const fav = (id: string) => ({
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
    })
    api.onGet(/^\/api\/v1\/me\/favorites$/, (call) => {
      const offset = Number(call.query.get('offset') ?? 0)
      if (offset === 0)
        return json([fav('f1'), fav('f2')], { total: 25, count: 2, limit: 20, offset: 0 })
      return errorResponse(403, '需要管理员权限', { error: { code: 'forbidden' } })
    })
    await loginAs(page, USER_A, '/profile')
    await expect(page.locator('.list')).toContainText('收藏公告 f1')
    await page.locator('.el-pager li.number', { hasText: '2' }).click()
    await expect(page.locator('.panel[data-state="forbidden"]')).toBeVisible()
    await expect(page.locator('.list')).toContainText('收藏公告 f1')
    await expect(page.locator('.profile')).toContainText('只读')
    await expect(page.locator('.profile')).toContainText('联系管理员')
    await expect(page.locator('.panel__toolbar')).toHaveCount(0)
    await expect(page.locator('.pager, .el-pagination')).toHaveCount(0)
    const cancelButtons = page.locator('.list__item').getByRole('button', { name: /取消收藏/ })
    await expect(cancelButtons.first()).toBeDisabled()
    await page.waitForTimeout(500)
    expect(api.count('DELETE', /^\/api\/v1\/me\/favorites\//)).toBe(0)
  })

  test('[WP7-H2] 公告块首次失败有独立错误与重试，只重发公告请求', async ({ page }) => {
    const api = await mockApi(page)
    let articleFail = true
    const today = daysAgo(0)
    api.onGet(/^\/api\/v1\/articles$/, (call) => {
      if (articleFail) return errorResponse(400, '公告列表异常')
      return json(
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
    })
    api.onGet(/^\/api\/v1\/categories$/, () => json(CATEGORIES))
    api.onGet(/^\/api\/v1\/categories\/stats$/, () => json(CATEGORY_STATS))
    api.onGet(/^\/api\/v1\/recommendations$/, () =>
      json([recommendationItem({ article_id: 'rec-1', title: '推荐公告一' })], {
        total: 1,
        limit: 10,
        personalized: false,
      }),
    )
    api.onGet(/^\/api\/v1\/todos$/, () => json([todoItem(1)], { total: 1 }))
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.block-error')).toContainText('公告列表加载失败')
    await expect(page.locator('.cards__placeholder')).toHaveCount(2)
    await expect(page.locator('.el-alert__title')).toHaveText('部分数据加载失败：公告列表')
    await expect(page.locator('.rec__item')).toContainText('推荐公告一')
    const recCalls = api.count('GET', /^\/api\/v1\/recommendations$/)
    const todoCalls = api.count('GET', /^\/api\/v1\/todos$/)
    const statsCalls = api.count('GET', /^\/api\/v1\/categories\/stats$/)
    articleFail = false
    await page.locator('.block-error').getByRole('button', { name: '重试公告' }).click()
    await expect(page.locator('.cards__item').first()).toContainText('1')
    await expect(page.locator('.block-error')).toHaveCount(0)
    await expect(page.locator('.el-alert')).toHaveCount(0)
    expect(api.count('GET', /^\/api\/v1\/recommendations$/)).toBe(recCalls)
    expect(api.count('GET', /^\/api\/v1\/todos$/)).toBe(todoCalls)
    expect(api.count('GET', /^\/api\/v1\/categories\/stats$/)).toBe(statsCalls)
  })

  test('[WP7-S2] 搜索 403（后端文案不匹配本地正则）按结构化状态映射权限态并引导联系管理员', async ({
    page,
  }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/search$/, () =>
      errorResponse(403, '需要服务级 API Key', { error: { code: 'api_key_required' } }),
    )
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect(page.locator('.search[data-state="forbidden"]')).toBeVisible()
    await expect(page.locator('.search')).toContainText('无权限执行检索')
    await expect(page.locator('.search')).toContainText('联系管理员')
    await expect(page.getByRole('button', { name: '重试', exact: true })).toHaveCount(0)
  })

  test('[WP7-A3] 详情 403 映射权限态并给出联系管理员引导，不显示普通重试', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/articles\/art-403$/, () =>
      errorResponse(403, '需要管理员权限', { error: { code: 'forbidden' } }),
    )
    await loginAs(page, USER_A, '/article/art-403')
    await expect(page.locator('.article[data-state="forbidden"]')).toBeVisible()
    await expect(page.locator('.article')).toContainText('无权查看该公告')
    await expect(page.locator('.article')).toContainText('联系管理员')
    await expect(page.getByRole('button', { name: '重新加载', exact: true })).toHaveCount(0)
  })
})
