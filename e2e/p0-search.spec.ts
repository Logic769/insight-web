import { test, expect } from './support/test'
import {
  mockApi,
  json,
  errorResponse,
  type MockApi,
  type ApiRequestRecord,
} from './support/mock-api'
import { loginAs, loginViaForm, logoutViaNav, historyKeyFor, STORAGE_KEYS } from './support/actions'
import {
  USER_A,
  USER_B,
  loginData,
  searchItem,
  searchGroups,
  searchPayload,
  articleItem,
  listMeta,
  ymd,
  daysAgo,
} from './support/data'
import type { SearchPayload } from '../src/api/search'

const SEARCH = /^\/api\/v1\/search$/
const ARTICLES = /^\/api\/v1\/articles$/

function payloadWith(
  query: string,
  count = 3,
  overrides: Partial<SearchPayload> = {},
): SearchPayload {
  const items = Array.from({ length: count }, (_, index) =>
    searchItem({
      article_id: `res-${index + 1}`,
      title: `结果-${query}-${index + 1}`,
    }),
  )
  return searchPayload({
    query,
    total: count,
    count,
    matched_tags: ['policy_release'],
    terms: [query],
    groups: searchGroups([{ category: 'project_application', count, items }]),
    ...overrides,
  })
}

async function afterSearch(api: MockApi, action: () => Promise<void>): Promise<ApiRequestRecord> {
  const before = api.count('GET', SEARCH)
  await action()
  await expect.poll(() => api.count('GET', SEARCH)).toBe(before + 1)
  return api.last('GET', SEARCH) as ApiRequestRecord
}

function installSearch(api: MockApi, payload: SearchPayload): void {
  api.onGet(SEARCH, () => json(payload))
}

test.describe('E 信息检索', () => {
  test('[E01] 搜索初始：无关键词不发请求，显示引导/热词/历史（字符串数组、截断 10 条）', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const history = Array.from({ length: 12 }, (_, index) => `历史词${index + 1}`)
    await loginAs(page, USER_A, '/search', {
      [historyKeyFor(USER_A)]: JSON.stringify(history),
    })
    await expect(page.locator('.empty__title')).toHaveText('输入关键词开始检索')
    await expect(page.locator('.hot button.el-button--small')).toHaveCount(8)
    await expect(page.locator('.history button.el-button--small')).toHaveCount(10)
    await expect(page.locator('.history button.el-button--small').first()).toHaveText('历史词1')
    await expect(page.locator('.history button.el-button--small').last()).toHaveText('历史词10')
    await expect(page.getByText('历史词11')).toHaveCount(0)
    expect(api.count('GET', SEARCH)).toBe(0)
    expect(api.count('GET', ARTICLES)).toBe(0)
    await expect(page.locator('#search-input')).toHaveValue('')
  })

  test('[E02] 关键词检索成功：参数正确并渲染 groups/cards/状态行', async ({ page }) => {
    const api = await mockApi(page)
    const items = [
      searchItem({
        article_id: 's1',
        title: '项目申报高价值公告',
        value_score: 0.9,
        value_band: 'high',
        relevance_reason: '高价值摘要句',
      }),
      searchItem({
        article_id: 's2',
        title: '项目申报普通公告',
        value_score: 0.5,
        value_band: 'medium',
      }),
      searchItem({
        article_id: 's3',
        title: '项目申报低价值公告',
        category: 'industry_policy',
        value_score: 0.3,
        value_band: 'low',
        relevance_reason: '不应出现的摘要',
      }),
    ]
    installSearch(
      api,
      searchPayload({
        query: '项目申报',
        total: 3,
        count: 3,
        matched_tags: ['policy_release'],
        terms: ['项目申报'],
        groups: searchGroups([
          { category: 'project_application', count: 2, items: items.slice(0, 2) },
          { category: 'industry_policy', count: 1, items: items.slice(2) },
        ]),
      }),
    )
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    const call = api.last('GET', SEARCH) as ApiRequestRecord
    expect(call.query.q).toEqual(['项目申报'])
    expect(call.query.per_category).toEqual(['100'])
    expect(call.query.include_body).toEqual(['false'])
    expect(call.query.sort).toEqual(['relevance'])
    expect(call.query.category).toBeUndefined()
    expect(call.query.source).toBeUndefined()
    expect(call.query.industry).toBeUndefined()
    await expect(page.locator('.results .card')).toHaveCount(3)
    await expect(page.locator('.card__title')).toHaveText([
      '项目申报高价值公告',
      '项目申报普通公告',
      '项目申报低价值公告',
    ])
    await expect(page.locator('.status')).toContainText('关键词「项目申报」')
    await expect(page.locator('.status')).toContainText('共找到 3 条结果')
    await expect(page.locator('.status')).toContainText('命中标签：政策发布')
    await expect(page.locator('.status')).toContainText(/用时 \d+ 毫秒/)
    await expect(page.locator('.card').first().locator('.card__terms')).toContainText(
      '命中：项目申报',
    )
    await expect(page.locator('.card').first().locator('.card__summary')).toContainText(
      '高价值摘要句',
    )
    await expect(page.locator('.card').nth(1).locator('.card__summary')).toHaveCount(0)
    await expect(page.locator('.card').nth(2).locator('.card__summary')).toHaveCount(0)
    await expect(page.locator('.card').first().locator('.el-tag').first()).toHaveText('项目申报')
    await expect(page.locator('.card').nth(2).locator('.el-tag').first()).toHaveText('行业政策')
  })

  test('[E03] 空白/纯空格关键词：不发送空查询请求，保持引导态', async ({ page }) => {
    const api = await mockApi(page)
    await loginAs(page, USER_A, '/search')
    await page.locator('#search-input').fill('   ')
    await page.locator('.searchbox .el-button--primary').click()
    await page.waitForTimeout(300)
    expect(api.count('GET', SEARCH)).toBe(0)
    expect(api.count('GET', ARTICLES)).toBe(0)
    expect(new URL(page.url()).searchParams.get('q')).toBeNull()
    await expect(page.locator('.empty__title')).toHaveText('输入关键词开始检索')
    await page.locator('#search-input').fill('  项目申报  ')
    const call = await afterSearch(api, () =>
      page.locator('.searchbox .el-button--primary').click(),
    )
    expect(call.query.q).toEqual(['项目申报'])
    await expect(page.locator('.results .card')).toHaveCount(3)
  })

  test('[E04] 清除关键词退出检索态并清 high；超长输入被限制为 100 字', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(SEARCH, (call) =>
      json(payloadWith(String(call.query.get('q') ?? ''), 2, { total: 2, count: 2 })),
    )
    await loginAs(page, USER_A, '/search?q=项目申报&high=1')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    expect(api.last('GET', SEARCH)?.query.value_band).toEqual(['high'])
    await expect(page.locator('.results .card')).toHaveCount(2)
    await page.locator('.searchbox .el-button', { hasText: '清除' }).click()
    await expect(page.locator('#search-input')).toHaveValue('')
    await expect(page.locator('.results')).toHaveCount(0)
    await expect(page.locator('.empty__title')).toHaveText('输入关键词开始检索')
    expect(new URL(page.url()).searchParams.get('q')).toBeNull()
    expect(new URL(page.url()).searchParams.get('high')).toBeNull()
    expect(api.count('GET', SEARCH)).toBe(1)
    await page.locator('.adv__toggle').click()
    const highCheckbox = page.locator('#adv-panel .el-checkbox', { hasText: '仅看高价值' })
    await expect(highCheckbox.locator('input')).not.toBeChecked()
    await expect(highCheckbox).toHaveClass(/is-disabled/)
    const longWord = 'a'.repeat(130)
    await page.locator('#search-input').fill(longWord)
    await expect
      .poll(async () => (await page.locator('#search-input').inputValue()).length)
      .toBe(100)
    const call = await afterSearch(api, () =>
      page.locator('.searchbox .el-button--primary').click(),
    )
    expect(call.query.q?.[0]).toHaveLength(100)
    expect(call.query.value_band).toBeUndefined()
  })

  test('[E05] 建议下拉：最多 8 条；↑↓/Enter/Esc/Tab/IME 行为正确', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(SEARCH, (call) =>
      json(payloadWith(String(call.query.get('q') ?? ''), 1, { total: 1, count: 1 })),
    )
    const history = [
      '项目甲',
      '项目乙',
      '项目丙',
      '项目丁',
      '项目戊',
      '项目己',
      '项目庚',
      '项目辛',
      '项目壬',
      '项目癸',
    ]
    await loginAs(page, USER_A, '/search', {
      [historyKeyFor(USER_A)]: JSON.stringify(history),
    })
    const input = page.locator('#search-input')
    await input.click()
    await input.fill('项目')
    const suggest = page.locator('.suggest__item')
    await expect(suggest).toHaveCount(8)
    await expect(suggest.first()).toHaveText('项目甲')
    await input.press('ArrowDown')
    await expect(suggest.nth(0)).toHaveAttribute('aria-selected', 'true')
    await input.press('ArrowDown')
    await expect(suggest.nth(1)).toHaveAttribute('aria-selected', 'true')
    await input.press('ArrowUp')
    await expect(suggest.nth(0)).toHaveAttribute('aria-selected', 'true')
    await input.press('Escape')
    await expect(page.locator('.suggest')).toHaveCount(0)
    await expect(page.locator('.suggest__item')).toHaveCount(0)
    // Reopen, select first suggestion, then IME Enter must not pick it.
    await input.fill('')
    await input.fill('项目')
    await expect(suggest).toHaveCount(8)
    await input.press('ArrowDown')
    await expect(suggest.first()).toHaveAttribute('aria-selected', 'true')
    await input.evaluate((el) => {
      el.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 229,
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    await page.waitForTimeout(200)
    expect(api.count('GET', SEARCH)).toBe(0)
    await expect(input).toHaveValue('项目')
    await expect(page.locator('.suggest')).toBeVisible()
    await input.press('Enter')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    expect(api.last('GET', SEARCH)?.query.q).toEqual(['项目甲'])
    await expect(input).toHaveValue('项目甲')
    await expect(page.locator('#search-input')).toHaveAttribute('aria-expanded', 'false')
    // Tab out closes the suggestion list and moves focus away.
    await input.fill('项目')
    await expect(suggest).toHaveCount(8)
    await input.press('Tab')
    await expect(page.locator('.suggest')).toHaveCount(0)
    const focusedId = await page.evaluate(() => document.activeElement?.id ?? '')
    expect(focusedId).not.toBe('search-input')
  })

  test('[E06] 搜索历史：最多 10 条去重提升、持久化、清空后建议消失', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(SEARCH, (call) =>
      json(payloadWith(String(call.query.get('q') ?? ''), 1, { total: 1, count: 1 })),
    )
    await loginAs(page, USER_A, '/search')
    const input = page.locator('#search-input')
    const wordButtons = page.locator('.history button.el-button--small')
    const search = async (word: string): Promise<void> => {
      await input.fill(word)
      await afterSearch(api, () => page.locator('.searchbox .el-button--primary').click())
      await expect(page.locator('.card__title').first()).toContainText(`结果-${word}-1`)
    }
    await search('词一')
    await expect(wordButtons).toHaveText(['词一'])
    await search('词二')
    await expect(wordButtons).toHaveText(['词二', '词一'])
    await search('词一')
    await expect(wordButtons).toHaveText(['词一', '词二'])
    for (let index = 3; index <= 11; index += 1) {
      await search(`词${index}`)
    }
    await expect(wordButtons).toHaveCount(10)
    await expect(wordButtons.first()).toHaveText('词11')
    await expect(wordButtons.last()).toHaveText('词一')
    await expect(page.getByText('词二', { exact: true })).toHaveCount(0)
    const storedRaw = await page.evaluate((key) => localStorage.getItem(key), historyKeyFor(USER_A))
    const stored = JSON.parse(storedRaw ?? '[]') as string[]
    expect(stored).toHaveLength(10)
    expect(stored[0]).toBe('词11')
    await page.reload()
    await expect(wordButtons).toHaveCount(10)
    await expect(wordButtons.first()).toHaveText('词11')
    await page.getByRole('button', { name: '清空历史', exact: true }).click()
    await expect(page.locator('.history')).toHaveCount(0)
    expect(await page.evaluate((key) => localStorage.getItem(key), historyKeyFor(USER_A))).toBe(
      '[]',
    )
    await input.click()
    await input.fill('词')
    await expect(page.locator('.suggest')).toHaveCount(0)
  })

  test('[E07] 搜索历史隔离：用户 A 的历史在 B 登录后不可见', async ({ page }) => {
    const api = await mockApi(page)
    api.onPost(/^\/api\/v1\/auth\/login$/, () => json(loginData(USER_B)))
    api.onGet(SEARCH, (call) =>
      json(payloadWith(String(call.query.get('q') ?? ''), 1, { total: 1, count: 1 })),
    )
    await loginAs(page, USER_A, '/search', {
      [historyKeyFor(USER_A)]: JSON.stringify(['甲专属历史词']),
    })
    await expect(page.locator('.history')).toContainText('甲专属历史词')
    await logoutViaNav(page)
    await loginViaForm(page, 'bob', 'Fake-pass-456')
    await page.waitForURL((url) => url.pathname === '/')
    await page.locator('.side__link', { hasText: '信息检索' }).click()
    await page.waitForURL((url) => url.pathname === '/search')
    await expect(page.locator('.history')).toHaveCount(0)
    await expect(page.getByText('甲专属历史词')).toHaveCount(0)
    expect(
      await page.evaluate((key) => localStorage.getItem(key), historyKeyFor(USER_A)),
    ).toBeNull()
    await page.locator('#search-input').fill('乙的搜索词')
    await afterSearch(api, () => page.locator('.searchbox .el-button--primary').click())
    await expect(page.locator('.history')).toContainText('乙的搜索词')
    expect(
      await page.evaluate((key) => localStorage.getItem(key), historyKeyFor(USER_B)),
    ).toContain('乙的搜索词')
    expect(
      await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.historyBase),
    ).toBeNull()
  })

  test('[E08] 分类多选：重复 category 参数、多选生效、结果与筛选一致', async ({ page }) => {
    const api = await mockApi(page)
    const groupSpecs = [
      {
        category: 'project_application',
        count: 2,
        items: [
          searchItem({ article_id: 'p1', title: '项目结果 1', category: 'project_application' }),
          searchItem({ article_id: 'p2', title: '项目结果 2', category: 'project_application' }),
        ],
      },
      {
        category: 'industry_policy',
        count: 2,
        items: [
          searchItem({ article_id: 'i1', title: '政策结果 1', category: 'industry_policy' }),
          searchItem({ article_id: 'i2', title: '政策结果 2', category: 'industry_policy' }),
        ],
      },
      {
        category: 'funding_subsidy',
        count: 1,
        items: [searchItem({ article_id: 'f1', title: '资金结果 1', category: 'funding_subsidy' })],
      },
    ]
    api.onGet(SEARCH, (call) => {
      const selected = call.query.getAll('category')
      const groups = selected.length
        ? groupSpecs.filter((group) => selected.includes(group.category))
        : groupSpecs
      const total = groups.reduce((sum, group) => sum + group.items.length, 0)
      return json(searchPayload({ query: '项目申报', total, count: total, groups }))
    })
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect(page.locator('.results .card')).toHaveCount(5)
    const projectChip = page.locator('.filters .el-button', { hasText: '项目申报' })
    const policyChip = page.locator('.filters .el-button', { hasText: '行业政策' })
    const first = await afterSearch(api, () => projectChip.click())
    expect(first.query.category).toEqual(['project_application'])
    await expect(page.locator('.results .card')).toHaveCount(2)
    await expect(page.locator('.card__title')).toHaveText(['项目结果 1', '项目结果 2'])
    await expect(projectChip).toHaveAttribute('aria-pressed', 'true')
    const second = await afterSearch(api, () => policyChip.click())
    expect(second.query.category).toEqual(['project_application', 'industry_policy'])
    await expect(page.locator('.results .card')).toHaveCount(4)
    await expect(page.locator('.card__title')).toHaveText([
      '项目结果 1',
      '项目结果 2',
      '政策结果 1',
      '政策结果 2',
    ])
    expect(new URL(page.url()).searchParams.getAll('category')).toEqual([
      'project_application',
      'industry_policy',
    ])
    await expect(page.locator('.results .card').filter({ hasText: '资金结果' })).toHaveCount(0)
    await expect(page.locator('.results .card .el-tag').first()).toBeVisible()
  })

  test('[E09] 浏览模式：无关键词+单选大类走 /v1/articles 服务端分页，相关度排序降级', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const all = Array.from({ length: 25 }, (_, index) =>
      articleItem({
        article_id: `cat-${index + 1}`,
        title: `浏览公告 ${index + 1}`,
        category: 'industry_policy',
      }),
    )
    api.onGet(ARTICLES, (call) => {
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      return json(all.slice(offset, offset + limit), listMeta(25, limit, offset))
    })
    await loginAs(page, USER_A, '/search?category=industry_policy')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    expect(api.count('GET', SEARCH)).toBe(0)
    const call = api.last('GET', ARTICLES) as ApiRequestRecord
    expect(call.query.category).toEqual(['industry_policy'])
    expect(call.query.sort).toEqual(['published_desc'])
    expect(call.query.limit).toEqual(['10'])
    expect(call.query.offset).toEqual(['0'])
    await expect(page.locator('.status')).toContainText('「行业政策」共 25 篇文章')
    await expect(page.locator('.results .card')).toHaveCount(10)
    await expect(page.locator('.pager__summary')).toHaveText('第 1 / 3 页')
    await page.locator('.adv__toggle').click()
    const relevanceSort = page
      .locator('#adv-panel .adv-row', { hasText: '排序方式' })
      .getByRole('button', { name: '关键词相关度优先' })
    const latestSort = page
      .locator('#adv-panel .adv-row', { hasText: '排序方式' })
      .getByRole('button', { name: '最新发布' })
    await expect(relevanceSort).toBeDisabled()
    await expect(relevanceSort).toHaveAttribute('aria-pressed', 'false')
    await expect(latestSort).toHaveAttribute('aria-pressed', 'true')
    const p2 = await afterRequestArticles(api, () =>
      page.locator('.el-pager li.number', { hasText: '2' }).click(),
    )
    expect(p2.query.offset).toEqual(['10'])
  })

  test('[E10] 浏览模式多选大类：收敛为第一个并提示，URL 与摘要一致', async ({ page }) => {
    const api = await mockApi(page)
    const all = Array.from({ length: 25 }, (_, index) =>
      articleItem({
        article_id: `cat-${index + 1}`,
        title: `浏览公告 ${index + 1}`,
        category: 'industry_policy',
      }),
    )
    api.onGet(ARTICLES, (call) => {
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      return json(all.slice(offset, offset + limit), listMeta(25, limit, offset))
    })
    await loginAs(page, USER_A, '/search?category=industry_policy&category=funding_subsidy')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    expect(api.last('GET', ARTICLES)?.query.category).toEqual(['industry_policy'])
    await expect(page.locator('.cat-hint')).toContainText(
      '浏览模式一次只看一个大类，已按「行业政策」筛选',
    )
    await expect(page.locator('.status')).toContainText('「行业政策」共 25 篇文章')
    await expect(page.locator('.adv__summary')).toContainText('分类 行业政策')
    const chip = page.locator('.filters .el-button', { hasText: '项目申报' })
    const call = await afterRequestArticles(api, () => chip.click())
    expect(call.query.category).toEqual(['project_application'])
    expect(call.query.offset).toEqual(['0'])
    expect(new URL(page.url()).searchParams.getAll('category')).toEqual(['project_application'])
    await expect(page.locator('.cat-hint')).toContainText('已按「项目申报」筛选')
    await expect(page.locator('.status')).toContainText('「项目申报」共 25 篇文章')
  })

  test('[E11] 发布单位多选 + 行业单选：参数正确、空来源不传、保留关键词条件', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(SEARCH, () => json(payloadWith('项目申报')))
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    expect(api.last('GET', SEARCH)?.query.source).toBeUndefined()
    expect(api.last('GET', SEARCH)?.query.industry).toBeUndefined()
    await page.locator('.adv__toggle').click()
    const sourceRow = page.locator('#adv-panel .adv-row', { hasText: '发布单位' })
    const industryRow = page.locator('#adv-panel .adv-row', { hasText: '行业领域' })
    const prov = await afterSearch(api, () =>
      sourceRow.getByRole('button', { name: /省科技厅/ }).click(),
    )
    expect(prov.query.source).toEqual(['prov-sci-tech'])
    expect(prov.query.q).toEqual(['项目申报'])
    const both = await afterSearch(api, () =>
      sourceRow.getByRole('button', { name: /市中小企业服务局/ }).click(),
    )
    expect(both.query.source).toEqual(['prov-sci-tech', 'city-sme'])
    const it = await afterSearch(api, () =>
      industryRow.getByRole('button', { name: /新一代信息技术/ }).click(),
    )
    expect(it.query.industry).toEqual(['next_gen_it'])
    expect(it.query.source).toEqual(['prov-sci-tech', 'city-sme'])
    expect(it.query.q).toEqual(['项目申报'])
    const energy = await afterSearch(api, () =>
      industryRow.getByRole('button', { name: /新能源/ }).click(),
    )
    expect(energy.query.industry).toEqual(['new_energy'])
    const cleared = await afterSearch(api, () =>
      industryRow.getByRole('button', { name: /新能源/ }).click(),
    )
    expect(cleared.query.industry).toBeUndefined()
    expect(cleared.query.source).toEqual(['prov-sci-tech', 'city-sme'])
    expect(new URL(page.url()).searchParams.getAll('source')).toEqual(['prov-sci-tech', 'city-sme'])
  })

  test('[E12] 时间筛选：7d/30d/custom 参数；倒置区间不发请求且不显示分页', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(SEARCH, () => json(payloadWith('项目申报')))
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    await page.locator('.adv__toggle').click()
    const time7 = await afterSearch(api, () =>
      page.locator('#adv-panel').getByRole('button', { name: '近 7 天', exact: true }).click(),
    )
    expect(time7.query.published_from).toEqual([daysAgo(6)])
    expect(time7.query.published_to).toEqual([ymd()])
    const time30 = await afterSearch(api, () =>
      page.locator('#adv-panel').getByRole('button', { name: '近 30 天', exact: true }).click(),
    )
    expect(time30.query.published_from).toEqual([daysAgo(29)])
    expect(time30.query.published_to).toEqual([ymd()])
    const countBefore = api.count('GET', SEARCH)
    await page.goto('/search?q=项目申报&range=custom&from=2026-02-10&to=2026-02-01')
    await expect(page.locator('.status')).toContainText('时间范围无效：开始日期不能晚于结束日期')
    await page.waitForTimeout(350)
    expect(api.count('GET', SEARCH)).toBe(countBefore)
    await expect(page.locator('.results')).toHaveCount(0)
    await expect(page.locator('.pager')).toHaveCount(0)
    await expect(page.locator('.empty')).toHaveCount(0)
    await page.locator('.adv__toggle').click()
    await expect(page.locator('.adv-error')).toBeVisible()
    await expect(page.locator('.adv-error')).toContainText('开始日期不能晚于结束日期')
    const custom = await (async () => {
      const before = api.count('GET', SEARCH)
      await page.goto('/search?q=项目申报&range=custom&from=2026-01-01&to=2026-01-15')
      await expect.poll(() => api.count('GET', SEARCH)).toBe(before + 1)
      return api.last('GET', SEARCH) as ApiRequestRecord
    })()
    expect(custom.query.published_from).toEqual(['2026-01-01'])
    expect(custom.query.published_to).toEqual(['2026-01-15'])
  })

  test('[E13] 仅看高价值：传 value_band=high 不传 min_relevance；无关键词禁用并清 URL high', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const highItems = [
      searchItem({ article_id: 'h1', title: '高价值 1', value_score: 0.9, value_band: 'high' }),
      searchItem({ article_id: 'h2', title: '高价值 2', value_score: 0.85, value_band: 'high' }),
    ]
    const lowItem = searchItem({
      article_id: 'l1',
      title: '低价值 1',
      value_score: 0.3,
      value_band: 'low',
    })
    api.onGet(SEARCH, (call) => {
      if (call.query.get('value_band') === 'high') {
        return json(
          searchPayload({
            query: '项目申报',
            total: 2,
            count: 2,
            groups: searchGroups([{ category: 'project_application', count: 2, items: highItems }]),
          }),
        )
      }
      return json(
        searchPayload({
          query: '项目申报',
          total: 3,
          count: 3,
          groups: searchGroups([
            { category: 'project_application', count: 3, items: [...highItems, lowItem] },
          ]),
        }),
      )
    })
    await loginAs(page, USER_A, '/search?q=项目申报&high=1')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    const call = api.last('GET', SEARCH) as ApiRequestRecord
    expect(call.query.value_band).toEqual(['high'])
    expect(call.query.min_relevance).toBeUndefined()
    await expect(page.locator('.results .card')).toHaveCount(2)
    await expect(page.locator('.status')).toContainText('共找到 2 条高价值结果')
    await page.locator('.adv__toggle').click()
    const highCheckbox = page.locator('#adv-panel .el-checkbox', { hasText: '仅看高价值' })
    await expect(highCheckbox.locator('input')).toBeChecked()
    await page.goto('/search?high=1')
    await page.waitForTimeout(300)
    expect(api.count('GET', SEARCH)).toBe(1)
    await page.locator('.adv__toggle').click()
    await expect(highCheckbox).toHaveClass(/is-disabled/)
    await expect(highCheckbox.locator('input')).not.toBeChecked()
    await expect(page.locator('.empty__title')).toHaveText('输入关键词开始检索')
    await afterRequestArticles(api, () =>
      page.locator('.filters .el-button', { hasText: '项目申报' }).click(),
    )
    const url = new URL(page.url())
    expect(url.searchParams.get('high')).toBeNull()
    expect(url.searchParams.get('category')).toBe('project_application')
  })

  test('[E14] 排序：relevance/published_desc/published_asc 映射；浏览模式隐藏/降级相关度', async ({
    page,
  }) => {
    const api = await mockApi(page)
    api.onGet(SEARCH, (call) =>
      json(
        payloadWith('项目申报', 3, {
          sort: (call.query.get('sort') as 'relevance') ?? 'relevance',
        }),
      ),
    )
    const all = Array.from({ length: 12 }, (_, index) =>
      articleItem({ article_id: `cat-${index + 1}`, category: 'industry_policy' }),
    )
    api.onGet(ARTICLES, (call) => {
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      return json(all.slice(offset, offset + limit), listMeta(12, limit, offset))
    })
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    await page.locator('.adv__toggle').click()
    const sortRow = page.locator('#adv-panel .adv-row', { hasText: '排序方式' })
    const desc = await afterSearch(api, () =>
      sortRow.getByRole('button', { name: '最新发布', exact: true }).click(),
    )
    expect(desc.query.sort).toEqual(['published_desc'])
    const asc = await afterSearch(api, () =>
      sortRow.getByRole('button', { name: '最早发布', exact: true }).click(),
    )
    expect(asc.query.sort).toEqual(['published_asc'])
    const rel = await afterSearch(api, () =>
      sortRow.getByRole('button', { name: '关键词相关度优先', exact: true }).click(),
    )
    expect(rel.query.sort).toEqual(['relevance'])
    expect(new URL(page.url()).searchParams.get('sort')).toBeNull()
    await page.goto('/search?category=industry_policy&sort=relevance')
    await expect.poll(() => api.count('GET', ARTICLES)).toBe(1)
    expect(api.last('GET', ARTICLES)?.query.sort).toEqual(['published_desc'])
    await page.locator('.adv__toggle').click()
    const browseSortRow = page.locator('#adv-panel .adv-row', { hasText: '排序方式' })
    await expect(browseSortRow.getByRole('button', { name: '关键词相关度优先' })).toBeDisabled()
    const browseAsc = await afterRequestArticles(api, () =>
      browseSortRow.getByRole('button', { name: '最早发布', exact: true }).click(),
    )
    expect(browseAsc.query.sort).toEqual(['published_asc'])
  })

  test('[E15] 分组结果：组内顺序不重排、total 与实际返回/分页口径说明', async ({ page }) => {
    const api = await mockApi(page)
    const groupItemsA = [
      searchItem({ article_id: 'a1', title: '甲组第一' }),
      searchItem({ article_id: 'a2', title: '甲组第二' }),
      searchItem({ article_id: 'a3', title: '甲组第三' }),
    ]
    const groupItemsB = [
      searchItem({ article_id: 'b1', title: '乙组第一', category: 'industry_policy' }),
      searchItem({ article_id: 'b2', title: '乙组第二', category: 'industry_policy' }),
    ]
    installSearch(
      api,
      searchPayload({
        query: '分组',
        total: 15,
        count: 5,
        groups: searchGroups([
          { category: 'project_application', count: 10, items: groupItemsA },
          { category: 'industry_policy', count: 7, items: groupItemsB },
        ]),
      }),
    )
    await loginAs(page, USER_A, '/search?q=分组')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    await expect(page.locator('.card__title')).toHaveText([
      '甲组第一',
      '甲组第二',
      '甲组第三',
      '乙组第一',
      '乙组第二',
    ])
    await expect(page.locator('.status')).toContainText('共找到 15 条结果')
    await expect(page.locator('.status')).toContainText('当前展示前 5 条')
    await expect(page.locator('.results .card')).toHaveCount(5)
    await expect(page.locator('.pager__summary')).toHaveText('第 1 / 1 页')
  })

  test('[E16] 截断与无日期：truncated 提示结果可能不完整、undated_excluded 说明未计入', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const items = [
      searchItem({ article_id: 'tr1', title: '截断结果 1' }),
      searchItem({ article_id: 'tr2', title: '截断结果 2' }),
    ]
    installSearch(
      api,
      searchPayload({
        query: '项目申报',
        total: 2,
        count: 2,
        truncated: true,
        undated_excluded: 3,
        groups: searchGroups([{ category: 'project_application', count: 2, items }]),
      }),
    )
    await loginAs(page, USER_A, '/search?q=项目申报')
    await expect(page.locator('.status')).toContainText('共找到至少 2 条结果')
    await expect(page.locator('.status')).toContainText('结果可能不完整')
    await expect(page.locator('.status')).toContainText('另有 3 篇无发布时间未计入')
    await expect(page.locator('.results .card')).toHaveCount(2)
  })

  test('[E17] 分页与深链：10/20/50、?high=1&page=2 直达、越界回末页', async ({ page }) => {
    const api = await mockApi(page)
    const items = Array.from({ length: 25 }, (_, index) =>
      searchItem({
        article_id: `pg-${index + 1}`,
        title: `项目申报结果 ${index + 1}`,
        value_score: 0.9,
        value_band: 'high',
      }),
    )
    const payload = searchPayload({
      query: '项目申报',
      total: 25,
      count: 25,
      groups: searchGroups([{ category: 'project_application', count: 25, items }]),
    })
    api.onGet(SEARCH, () => json(payload))
    await loginAs(page, USER_A, '/search?q=项目申报&high=1&page=2')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    await expect(page.locator('.results .card')).toHaveCount(10)
    await expect(page.locator('.card__title').first()).toHaveText('项目申报结果 11')
    await expect(page.locator('.pager__summary')).toHaveText('第 2 / 3 页')
    await page.locator('.el-pager li.number', { hasText: '3' }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('3')
    await expect(page.locator('.results .card')).toHaveCount(5)
    await expect(page.locator('.card__title').first()).toHaveText('项目申报结果 21')
    expect(api.count('GET', SEARCH)).toBe(1)
    const pager = page.locator('.pager')
    await pager.locator('.el-select').click()
    await page.locator('.el-select-dropdown__item', { hasText: '20条/页' }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('size')).toBe('20')
    await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBeNull()
    await expect(page.locator('.results .card')).toHaveCount(20)
    expect(api.count('GET', SEARCH)).toBe(1)
    const before = api.count('GET', SEARCH)
    await page.goto('/search?q=项目申报&high=1&page=9')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(before + 1)
    await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('3')
    await expect(page.locator('.results .card')).toHaveCount(5)
    await expect(page.locator('.pager__summary')).toHaveText('第 3 / 3 页')
    expect(api.count('GET', SEARCH)).toBe(before + 1)
  })

  test('[E18] 空结果/错误可重试/竞态：清除旧结果、旧响应不覆盖新检索', async ({ page }) => {
    const api = await mockApi(page)
    let fail = true
    api.onGet(SEARCH, (call) => {
      const q = String(call.query.get('q') ?? '')
      if (q === '无结果词') {
        return json(
          searchPayload({ query: q, total: 0, count: 0, matched_tags: [], terms: [], groups: [] }),
        )
      }
      if (q === '会失败' && fail) return errorResponse(400, '检索服务异常')
      if (q === '旧慢词') {
        return {
          delayMs: 900,
          ...json(payloadWith(q, 1, { total: 1, count: 1 })),
        }
      }
      if (q === '新快词') return json(payloadWith(q, 1, { total: 1, count: 1 }))
      return json(payloadWith(q, 2, { total: 2, count: 2 }))
    })
    await loginAs(page, USER_A, '/search?q=无结果词')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    await expect(page.locator('.empty__title')).toHaveText('没有找到相关公告')
    await expect(page.locator('.status')).toContainText('没有找到与「无结果词」相关的公告')
    await expect(page.locator('.results')).toHaveCount(0)
    const input = page.locator('#search-input')
    const submit = page.locator('.searchbox .el-button--primary')
    await input.fill('会失败')
    await afterSearch(api, () => submit.click())
    await expect(page.locator('.empty__title')).toHaveText('检索失败')
    await expect(page.locator('.empty__desc')).toContainText('检索服务异常')
    await expect(page.locator('.status')).toContainText('本次检索失败')
    await expect(page.locator('.results')).toHaveCount(0)
    await expect(page.locator('.pager')).toHaveCount(0)
    fail = false
    await afterSearch(api, () =>
      page.locator('.empty').getByRole('button', { name: '重试' }).click(),
    )
    await expect(page.locator('.results .card')).toHaveCount(2)
    await expect(page.locator('.card__title').first()).toContainText('结果-会失败')
    await expect(page.locator('.empty')).toHaveCount(0)
    // Race: slow old query vs fast new query.
    await input.fill('旧慢词')
    await afterSearch(api, () => submit.click())
    await input.fill('新快词')
    await afterSearch(api, () => submit.click())
    await expect(page.locator('.card__title')).toHaveText('结果-新快词-1')
    await page.waitForTimeout(1100)
    await expect(page.locator('.card__title')).toHaveText('结果-新快词-1')
    await expect(page.getByText('结果-旧慢词-1')).toHaveCount(0)
  })
})

async function afterRequestArticles(
  api: MockApi,
  action: () => Promise<void>,
): Promise<ApiRequestRecord> {
  const before = api.count('GET', ARTICLES)
  await action()
  await expect.poll(() => api.count('GET', ARTICLES)).toBe(before + 1)
  return api.last('GET', ARTICLES) as ApiRequestRecord
}
