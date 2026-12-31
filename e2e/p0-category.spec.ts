import { test, expect } from './support/test'
import {
  mockApi,
  json,
  errorResponse,
  type MockApi,
  type ApiRequestRecord,
} from './support/mock-api'
import { loginAs } from './support/actions'
import { USER_A, articleItem, listMeta, daysAgo, ymd } from './support/data'
import type { ArticleSort } from '../src/api/articles'

const ARTICLES = /^\/api\/v1\/articles$/

function allArticles(total = 25) {
  return Array.from({ length: total }, (_, index) =>
    articleItem({
      article_id: `art-${String(index + 1).padStart(3, '0')}`,
      title: `合成公告 ${index + 1}`,
    }),
  )
}

function installTable(api: MockApi, total = 25): void {
  const all = allArticles(total)
  api.onGet(ARTICLES, (call) => {
    const limit = Number(call.query.get('limit') ?? 10)
    const offset = Number(call.query.get('offset') ?? 0)
    const sort = (call.query.get('sort') ?? 'published_desc') as ArticleSort
    return json(all.slice(offset, offset + limit), listMeta(total, limit, offset, sort))
  })
}

async function afterRequest(api: MockApi, action: () => Promise<void>): Promise<ApiRequestRecord> {
  const before = api.count('GET', ARTICLES)
  await action()
  await expect.poll(() => api.count('GET', ARTICLES)).toBe(before + 1)
  return api.last('GET', ARTICLES) as ApiRequestRecord
}

test.describe('D 分类浏览', () => {
  test('[D01] 分类页默认：全部大类、published_desc、每页 10、offset=0', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api, 25)
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const first = api.last('GET', ARTICLES) as ApiRequestRecord
    expect(first.query.category).toBeUndefined()
    expect(first.query.sort).toEqual(['published_desc'])
    expect(first.query.limit).toEqual(['10'])
    expect(first.query.offset).toEqual(['0'])
    await expect(page.locator('.tab[aria-selected="true"]')).toHaveText('全部')
    await expect(page.locator('.chip--active', { hasText: '全部' }).first()).toBeVisible()
    await expect(page.locator('.status')).toContainText('共 25 条公告')
    await expect(page.locator('.results .card')).toHaveCount(10)
    await expect(page.locator('.pager__summary')).toHaveText('第 1 / 3 页')
  })

  test('[D02] 四个 Tab 文案/顺序与查询参数；再点全部不带 category', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api)
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const tabs = page.locator('.tabs .tab')
    await expect(tabs).toHaveText(['政策类', '项目申报类', '资金奖补类', '全部'])
    const expected: [string, string, string][] = [
      ['政策类', 'industry_policy', 'policy'],
      ['项目申报类', 'project_application', 'project'],
      ['资金奖补类', 'funding_subsidy', 'funding'],
    ]
    for (const [label, category, tab] of expected) {
      const call = await afterRequest(api, () => tabs.filter({ hasText: label }).click())
      expect(call.query.category).toEqual([category])
      expect(new URL(page.url()).searchParams.get('cat')).toBe(category)
      expect(new URL(page.url()).searchParams.get('tab')).toBe(tab)
      await expect(tabs.filter({ hasText: label })).toHaveAttribute('aria-selected', 'true')
    }
    const allCall = await afterRequest(api, () => tabs.filter({ hasText: '全部' }).click())
    expect(allCall.query.category).toBeUndefined()
    const url = new URL(page.url())
    expect(url.searchParams.get('tab')).toBe('all')
    expect(url.searchParams.get('cat')).toBeNull()
    await expect(tabs.filter({ hasText: '全部' })).toHaveAttribute('aria-selected', 'true')
  })

  test('[D03] 二级大类 chip 直达人才申报、四个 Tab 均不高亮；点 Tab 同步 chip', async ({
    page,
  }) => {
    const api = await mockApi(page)
    installTable(api)
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const talentChip = page.locator('.filters .chip', { hasText: '人才申报' }).first()
    const call = await afterRequest(api, () => talentChip.click())
    expect(call.query.category).toEqual(['talent_application'])
    expect(new URL(page.url()).searchParams.get('cat')).toBe('talent_application')
    await expect(page.locator('.tabs .tab[aria-selected="true"]')).toHaveCount(0)
    await expect(talentChip).toHaveClass(/chip--active/)
    await expect(page.locator('.filters__summary')).toContainText('大类 人才申报')
    const tabCall = await afterRequest(api, () =>
      page.locator('.tabs .tab', { hasText: '政策类' }).click(),
    )
    expect(tabCall.query.category).toEqual(['industry_policy'])
    const industryChip = page.locator('.filters .chip', { hasText: '行业政策' }).first()
    await expect(industryChip).toHaveClass(/chip--active/)
    await expect(talentChip).not.toHaveClass(/chip--active/)
  })

  test('[D04] 发布单位多选：重复参数、再点取消、不影响其它筛选', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api)
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const sourceProv = page.locator('.filters .chip', { hasText: '省科技厅' })
    const sourceCity = page.locator('.filters .chip', { hasText: '市中小企业服务局' })
    await expect(sourceProv).toBeVisible()
    const first = await afterRequest(api, () => sourceProv.click())
    expect(first.query.source).toEqual(['prov-sci-tech'])
    expect(new URL(page.url()).searchParams.getAll('source')).toEqual(['prov-sci-tech'])
    const second = await afterRequest(api, () => sourceCity.click())
    expect(second.query.source).toEqual(['prov-sci-tech', 'city-sme'])
    expect(new URL(page.url()).searchParams.getAll('source')).toEqual(['prov-sci-tech', 'city-sme'])
    await expect(sourceProv).toHaveClass(/chip--active/)
    await expect(sourceCity).toHaveClass(/chip--active/)
    const third = await afterRequest(api, () => sourceProv.click())
    expect(third.query.source).toEqual(['city-sme'])
    expect(new URL(page.url()).searchParams.getAll('source')).toEqual(['city-sme'])
    expect(third.query.category).toBeUndefined()
    expect(third.query.industry).toBeUndefined()
    expect(third.query.sort).toEqual(['published_desc'])
  })

  test('[D05] 行业单选：选中/切换/取消映射 industry 参数', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api)
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const it = page.locator('.filters .chip', { hasText: '新一代信息技术' })
    const energy = page.locator('.filters .chip', { hasText: '新能源' })
    const first = await afterRequest(api, () => it.click())
    expect(first.query.industry).toEqual(['next_gen_it'])
    expect(new URL(page.url()).searchParams.get('industry')).toBe('next_gen_it')
    const second = await afterRequest(api, () => energy.click())
    expect(second.query.industry).toEqual(['new_energy'])
    expect(new URL(page.url()).searchParams.getAll('industry')).toEqual(['new_energy'])
    await expect(it).not.toHaveClass(/chip--active/)
    await expect(energy).toHaveClass(/chip--active/)
    const third = await afterRequest(api, () => energy.click())
    expect(third.query.industry).toBeUndefined()
    expect(new URL(page.url()).searchParams.get('industry')).toBeNull()
    await expect(page.locator('.filters__summary')).toHaveText('未叠加筛选条件')
  })

  test('[D06] 时间范围：近 7/30 天含今天、自定义起止、清空为 null、跨年回退', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api)
    await page.clock.install({ time: new Date('2026-01-03T10:00:00+08:00') })
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const seven = await afterRequest(api, () =>
      page.getByRole('button', { name: '近 7 天', exact: true }).click(),
    )
    expect(seven.query.published_from).toEqual(['2025-12-28'])
    expect(seven.query.published_to).toEqual(['2026-01-03'])
    const thirty = await afterRequest(api, () =>
      page.getByRole('button', { name: '近 30 天', exact: true }).click(),
    )
    expect(thirty.query.published_from).toEqual(['2025-12-05'])
    expect(thirty.query.published_to).toEqual(['2026-01-03'])
    await page.getByRole('button', { name: '自定义', exact: true }).click()
    const inputs = page.locator('.el-date-editor input')
    await expect(inputs).toHaveCount(2)
    const first = await afterRequest(api, async () => {
      await inputs.nth(0).fill('2026-01-01')
      await inputs.nth(0).press('Enter')
    })
    expect(first.query.published_from).toEqual(['2026-01-01'])
    const second = await afterRequest(api, async () => {
      await inputs.nth(1).fill('2026-01-03')
      await inputs.nth(1).press('Enter')
    })
    expect(second.query.published_from).toEqual(['2026-01-01'])
    expect(second.query.published_to).toEqual(['2026-01-03'])
    expect(new URL(page.url()).searchParams.get('range')).toBe('custom')
    // Clearing both dates must drop the parameters entirely (null normalized to '').
    const clearedStart = await afterRequest(api, async () => {
      await inputs.nth(0).click()
      await inputs.nth(0).press('Control+a')
      await inputs.nth(0).press('Delete')
      await inputs.nth(0).press('Enter')
    })
    expect(clearedStart.query.published_from).toBeUndefined()
    expect(clearedStart.query.published_to).toEqual(['2026-01-03'])
    const cleared = await afterRequest(api, async () => {
      await inputs.nth(1).click()
      await inputs.nth(1).press('Control+a')
      await inputs.nth(1).press('Delete')
      await inputs.nth(1).press('Enter')
    })
    expect(cleared.query.published_from).toBeUndefined()
    expect(cleared.query.published_to).toBeUndefined()
    expect(new URL(page.url()).searchParams.get('from')).toBeNull()
    expect(new URL(page.url()).searchParams.get('to')).toBeNull()
  })

  test('[D07] 起止倒置：不发请求、显示错误、不叠加空结果/分页', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api)
    await loginAs(page, USER_A, '/category?range=custom&from=2026-02-10&to=2026-02-01')
    await expect(page.locator('.adv-error')).toContainText('开始日期不能晚于结束日期')
    await expect(page.locator('.status')).toContainText('时间范围无效')
    await page.waitForTimeout(300)
    expect(api.count('GET', ARTICLES)).toBe(0)
    await expect(page.locator('.results')).toHaveCount(0)
    await expect(page.locator('.pager')).toHaveCount(0)
    await expect(page.locator('.empty')).toHaveCount(0)
    await expect(page.locator('.skeleton')).toHaveCount(0)
  })

  test('[D08] 排序：四种排序映射后端 sort；旧 relevance 值归一化为价值分', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api)
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const cases: [string, string][] = [
      ['价值 ↓', 'value_score_desc'],
      ['价值 ↑', 'value_score_asc'],
      ['发布时间 ↑', 'published_asc'],
      ['发布时间 ↓', 'published_desc'],
    ]
    for (const [label, sort] of cases) {
      const call = await afterRequest(api, () =>
        page.locator('.filters .chip', { hasText: label }).click(),
      )
      expect(call.query.sort).toEqual([sort])
    }
    await page.goto('/category?sort=relevance_desc')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(6)
    expect(api.last('GET', ARTICLES)?.query.sort).toEqual(['value_score_desc'])
    await expect(page.locator('.chip--active', { hasText: '价值 ↓' })).toBeVisible()
    await page.goto('/category?sort=relevance_score_desc')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(7)
    expect(api.last('GET', ARTICLES)?.query.sort).toEqual(['value_score_desc'])
    await page.goto('/category?sort=confidence_desc')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(8)
    expect(api.last('GET', ARTICLES)?.query.sort).toEqual(['published_desc'])
  })

  test('[D09] 分页：切 20/50 回第 1 页改 offset；页码越界自动回末页重取', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api, 25)
    await loginAs(page, USER_A, '/category')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const page2 = await afterRequest(api, () =>
      page.locator('.el-pager li.number', { hasText: '2' }).click(),
    )
    expect(page2.query.offset).toEqual(['10'])
    expect(page2.query.limit).toEqual(['10'])
    expect(new URL(page.url()).searchParams.get('page')).toBe('2')
    await expect(page.locator('.results .card__title').first()).toHaveText('合成公告 11')
    // Switch page size to 20: page resets to 1 and offset becomes 0.
    const sizeSelect = page.locator('.el-pagination .el-select')
    await sizeSelect.click()
    const size20 = await afterRequest(api, () =>
      page.locator('.el-select-dropdown__item', { hasText: '20条/页' }).click(),
    )
    expect(size20.query.limit).toEqual(['20'])
    expect(size20.query.offset).toEqual(['0'])
    const url20 = new URL(page.url())
    expect(url20.searchParams.get('size')).toBe('20')
    expect(url20.searchParams.get('page')).toBeNull()
    await expect(page.locator('.results .card')).toHaveCount(20)
    await sizeSelect.click()
    const size50 = await afterRequest(api, () =>
      page.locator('.el-select-dropdown__item', { hasText: '50条/页' }).click(),
    )
    expect(size50.query.limit).toEqual(['50'])
    expect(size50.query.offset).toEqual(['0'])
    await expect(page.locator('.results .card')).toHaveCount(25)
    // Out-of-range page: first fetch page 9, then auto-correct to the last page (3) and refetch.
    const before = api.count('GET', ARTICLES)
    await page.goto('/category?page=9&size=10')
    await expect.poll(() => api.count('GET', ARTICLES), { timeout: 8000 }).toBe(before + 2)
    const tail = api.calls('GET', ARTICLES).slice(-2)
    expect(tail[0].query.offset).toEqual(['80'])
    expect(tail[1].query.offset).toEqual(['20'])
    await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('3')
    await expect(page.locator('.pager__summary')).toHaveText('第 3 / 3 页')
    await expect(page.locator('.results .card')).toHaveCount(5)
    await expect(page.locator('.results .card__title').first()).toHaveText('合成公告 21')
  })

  test('[D10] URL 状态：带参直达、筛选写 URL、前进后退还原且不重复请求', async ({ page }) => {
    const api = await mockApi(page)
    installTable(api, 25)
    const query =
      '/category?cat=project_application&sort=value_score_desc&source=prov-sci-tech&source=city-sme&industry=next_gen_it&page=2&size=20&range=7d'
    await loginAs(page, USER_A, query)
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    const first = api.last('GET', ARTICLES) as ApiRequestRecord
    expect(first.query.category).toEqual(['project_application'])
    expect(first.query.sort).toEqual(['value_score_desc'])
    expect(first.query.source).toEqual(['prov-sci-tech', 'city-sme'])
    expect(first.query.industry).toEqual(['next_gen_it'])
    expect(first.query.limit).toEqual(['20'])
    expect(first.query.offset).toEqual(['20'])
    expect(first.query.published_from).toEqual([daysAgo(6)])
    expect(first.query.published_to).toEqual([ymd()])
    await expect(page.locator('.tab[aria-selected="true"]')).toHaveText('项目申报类')
    await expect(page.locator('.filters .chip--active', { hasText: '价值 ↓' })).toBeVisible()
    await expect(page.locator('.filters .chip--active', { hasText: '省科技厅' })).toBeVisible()
    await expect(
      page.locator('.filters .chip--active', { hasText: '新一代信息技术' }),
    ).toBeVisible()
    await expect(page.locator('.pager__summary')).toHaveText('第 2 / 2 页')
    const countByCategory = (category: string) =>
      api.calls('GET', ARTICLES).filter((item) => (item.query.category?.[0] ?? '') === category)
        .length
    await expect.poll(() => countByCategory('project_application')).toBe(1)
    // Change a filter via UI: writes URL and requests the new state exactly once.
    await page.locator('.tabs .tab', { hasText: '政策类' }).click()
    await expect.poll(() => countByCategory('industry_policy')).toBe(1)
    await expect.poll(() => new URL(page.url()).searchParams.get('cat')).toBe('industry_policy')
    expect(new URL(page.url()).searchParams.get('page')).toBeNull()
    await page.waitForTimeout(250)
    expect(countByCategory('industry_policy')).toBe(1)
    // Back restores the previous state and refetches it once.
    await page.goBack()
    await expect.poll(() => countByCategory('project_application')).toBe(2)
    await expect.poll(() => new URL(page.url()).searchParams.get('cat')).toBe('project_application')
    expect(new URL(page.url()).searchParams.get('page')).toBe('2')
    await expect(page.locator('.tab[aria-selected="true"]')).toHaveText('项目申报类')
    await page.waitForTimeout(250)
    expect(countByCategory('project_application')).toBe(2)
    expect(countByCategory('industry_policy')).toBe(1)
    // Forward restores the second state, again once.
    await page.goForward()
    await expect.poll(() => countByCategory('industry_policy')).toBe(2)
    expect(new URL(page.url()).searchParams.get('cat')).toBe('industry_policy')
    await page.waitForTimeout(250)
    expect(countByCategory('industry_policy')).toBe(2)
    // Reload restores the same state and sends exactly one more request.
    await page.reload()
    await expect.poll(() => countByCategory('industry_policy')).toBe(3)
    await page.waitForTimeout(250)
    expect(countByCategory('industry_policy')).toBe(3)
  })

  test('[D11] 空结果：空态 + 重置筛选恢复默认并重新请求', async ({ page }) => {
    const api = await mockApi(page)
    const all = allArticles(5)
    api.onGet(ARTICLES, (call) => {
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      const filtered = Boolean(
        call.query.get('category') ||
        call.query.get('source') ||
        call.query.get('industry') ||
        call.query.get('published_from') ||
        call.query.get('published_to'),
      )
      const list = filtered ? [] : all
      const total = filtered ? 0 : all.length
      return json(list.slice(offset, offset + limit), listMeta(total, limit, offset))
    })
    await loginAs(page, USER_A, '/category?cat=industry_policy')
    await expect(page.locator('.empty__title')).toHaveText('没有符合条件的公告')
    await expect(page.locator('.empty__desc')).toContainText('当前筛选：大类 行业政策')
    await expect(page.locator('.status')).toContainText('共 0 条公告（大类 行业政策）')
    const before = api.count('GET', ARTICLES)
    await page.locator('.empty').getByRole('button', { name: '重置筛选' }).click()
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(before + 1)
    const reset = api.last('GET', ARTICLES) as ApiRequestRecord
    expect(reset.query.category).toBeUndefined()
    expect(reset.query.published_from).toBeUndefined()
    await expect(page.locator('.results .card')).toHaveCount(5)
    await expect(page.locator('.status')).toContainText('共 5 条公告')
    expect(new URL(page.url()).searchParams.get('cat')).toBeNull()
    await expect(page.locator('.filters__summary')).toHaveText('未叠加筛选条件')
  })

  test('[D12] 加载失败可重试；迟到的旧响应不覆盖新筛选', async ({ page }) => {
    const api = await mockApi(page)
    let fail = true
    const all = allArticles(10)
    api.onGet(ARTICLES, (call) => {
      if (fail) return errorResponse(400, '公告服务暂不可用')
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      return json(all.slice(offset, offset + limit), listMeta(all.length, limit, offset))
    })
    await loginAs(page, USER_A, '/category')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败')
    await expect(page.locator('.empty__desc')).toContainText('公告服务暂不可用')
    await expect(page.locator('.status')).toContainText('本次加载失败')
    expect(api.count('GET', ARTICLES)).toBe(1)
    fail = false
    await page.locator('.empty').getByRole('button', { name: '重试' }).click()
    await expect(page.locator('.results .card')).toHaveCount(10)
    await expect(page.locator('.empty')).toHaveCount(0)
    // Race: slow "all" request vs fast "policy" request.
    await page.goto('/login')
    let calls = 0
    api.onGet(ARTICLES, (call) => {
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      calls += 1
      if (call.query.get('category') === 'industry_policy') {
        return json(
          [
            articleItem({
              article_id: 'new-policy',
              title: '新政策公告',
              category: 'industry_policy',
            }),
          ],
          listMeta(1, limit, offset),
        )
      }
      return {
        delayMs: 900,
        ...json(
          [articleItem({ article_id: 'old-all', title: '旧全部公告' })],
          listMeta(1, limit, offset),
        ),
      }
    })
    await page.goto('/category')
    await expect.poll(() => calls).toBe(1)
    await page.locator('.tabs .tab', { hasText: '政策类' }).click()
    await expect.poll(() => calls).toBe(2)
    await expect(page.locator('.results .card__title')).toHaveText('新政策公告')
    await page.waitForTimeout(1100)
    await expect(page.locator('.results .card__title')).toHaveText('新政策公告')
    await expect(page.getByText('旧全部公告')).toHaveCount(0)
  })
})
