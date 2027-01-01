/**
 * 单元测试：检索页（src/views/SearchView.vue）。
 *
 * 这些用例全部盯住「界面自相矛盾」这一类真 bug —— 它们不会让页面报错，
 * 但会让用户看到两组互相打架的信息（URL 说第 2 页、分页器说第 1 页；
 * 错误提示和「没有找到」同屏；选中了却取消不掉的筛选项）。
 *
 * 覆盖：
 * 1. 点「自定义」必须真的弹出日期框（B3：曾因 URL 不记 range 被打回「全部时间」）；
 * 2. 直达 ?high=1&page=2 必须停在第 2 页（S11：曾被 watch 打回第 1 页）；
 * 3. 页码越界必须收敛到末页（S12）；
 * 4. 无关键词时 URL 里的 high=1 必须被丢弃（S14）；
 * 5. 自定义区间倒置时不发请求、错误提示与空态不同屏（S13）；
 * 6. 后端返回 undated_excluded / truncated 时状态行要说明（N12）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { SearchItem, SearchPayload } from '@/api/search'
import ArticleCard from '@/components/ArticleCard.vue'
import AppPager from '@/components/AppPager.vue'
import { HttpError } from '@/api/http'
import { STORAGE_KEYS, searchHistoryKey } from '@/utils/storageKeys'

vi.mock('@/api/search', () => ({ searchArticles: vi.fn() }))
vi.mock('@/api/articles', () => ({ listArticles: vi.fn() }))
vi.mock('@/api/sources', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/sources')>()),
  listSources: vi.fn(),
}))
vi.mock('@/api/industries', () => ({ listIndustries: vi.fn() }))
vi.mock('@/api/tags', () => ({
  listTags: vi.fn(),
  tagName: (defs: { id: string; name: string }[], id: string) =>
    defs.find((item) => item.id === id)?.name ?? id,
}))

const { searchArticles } = await import('@/api/search')
const { listArticles } = await import('@/api/articles')
const { listSources } = await import('@/api/sources')
const { listIndustries } = await import('@/api/industries')
const { listTags } = await import('@/api/tags')
const SearchView = (await import('@/views/SearchView.vue')).default

const Blank = { template: '<div />' }

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/search', name: 'search', component: Blank },
      { path: '/article/:id', name: 'article', component: Blank },
    ],
  })
}

function makeItem(id: string, score = 0.9): SearchItem {
  return {
    article_id: id,
    source: 'ctp_kjb',
    url: 'https://example.com/' + id,
    title: '关于申报 ' + id + ' 的通知',
    published_at: '2026-11-01 09:00:00',
    published_at_utc: '2026-11-01 01:00:00',
    content_length: 1200,
    category: 'project_application',
    category_confidence: 0.9,
    industry: 'next_gen_it',
    industry_confidence: 0.8,
    tags: [],
    relevance_score: score,
    relevance_reason: '含申报截止时间与资助额度，信息具体可行动。',
    relevance: {
      score,
      tag_confidence: 0.9,
      title_hits: 1,
      body_hits: 2,
      matched_tags: ['project_application'],
      matched_terms: ['申报'],
    },
  }
}

function makePayload(items: SearchItem[], extra: Partial<SearchPayload> = {}): SearchPayload {
  return {
    query: '申报',
    matched_tags: ['project_application'],
    terms: ['申报'],
    total: items.length,
    total_scope: 'exact',
    groups: [{ category: 'project_application', count: items.length, items }],
    sort: 'relevance',
    ...extra,
  }
}

/** 等到「导航 + 请求 + watch 回填」全部落地（单次 flushPromises 不够，导航是异步的） */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

async function mountAt(path: string) {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(SearchView, { global: { plugins: [router] } })
  await settle()
  return { wrapper, router }
}

function buttonByText(
  wrapper: Awaited<ReturnType<typeof mountAt>>['wrapper'],
  text: string,
): ReturnType<typeof wrapper.findAll>[number] | undefined {
  return wrapper.findAll('button').find((node) => node.text().trim() === text)
}

beforeEach(() => {
  vi.mocked(searchArticles).mockReset()
  vi.mocked(listArticles).mockReset()
  vi.mocked(listSources).mockReset()
  vi.mocked(listIndustries).mockReset()
  vi.mocked(listTags).mockReset()
  vi.mocked(searchArticles).mockResolvedValue(makePayload([makeItem('a1')]))
  vi.mocked(listArticles).mockResolvedValue({
    items: [],
    total: 0,
    limit: 10,
    offset: 0,
    sort: 'published_desc',
    undatedExcluded: 0,
  })
  vi.mocked(listSources).mockResolvedValue([])
  vi.mocked(listIndustries).mockResolvedValue([])
  vi.mocked(listTags).mockResolvedValue([])
})

describe('时间范围：自定义（B3 回归）', () => {
  it('点「自定义」立刻出现两个日期输入框', async () => {
    const { wrapper, router } = await mountAt('/search')

    expect(wrapper.findAllComponents({ name: 'ElDatePicker' })).toHaveLength(0)
    await buttonByText(wrapper, '自定义')!.trigger('click')
    await settle()

    expect(wrapper.findAllComponents({ name: 'ElDatePicker' })).toHaveLength(2)
    // 关键：range 必须写进 URL，否则任何一次 applyFromRoute 都会把它还原成「全部时间」
    expect(router.currentRoute.value.query.range).toBe('custom')
  })

  it('URL 带 range=custom 时刷新（重新挂载）仍停在自定义', async () => {
    const first = await mountAt('/search')
    await buttonByText(first.wrapper, '自定义')!.trigger('click')
    await settle()
    const url = first.router.currentRoute.value.fullPath
    first.wrapper.unmount()

    // 用同一个 URL 重新挂载，模拟刷新
    const { wrapper } = await mountAt(url)
    expect(wrapper.findAllComponents({ name: 'ElDatePicker' })).toHaveLength(2)
  })

  it('从「近 7 天」切到「自定义」会清掉日期条件，但不弹回「全部时间」', async () => {
    const { wrapper, router } = await mountAt('/search')
    await buttonByText(wrapper, '近 7 天')!.trigger('click')
    await settle()
    expect(router.currentRoute.value.query.range).toBe('7d')

    await buttonByText(wrapper, '自定义')!.trigger('click')
    await settle()
    expect(router.currentRoute.value.query.range).toBe('custom')
    expect(router.currentRoute.value.query.from).toBeUndefined()
    expect(wrapper.findAllComponents({ name: 'ElDatePicker' })).toHaveLength(2)
  })
})

function makeBrowseItem(id: string) {
  return {
    article_id: id,
    source: 'ctp_kjb',
    url: 'https://example.com/' + id,
    title: '浏览公告 ' + id,
    published_at: '2026-11-01 09:00:00',
    published_at_utc: '2026-11-01 01:00:00',
    content_length: 800,
    category: 'industry_policy',
    category_confidence: 0.8,
    category_engine: 'llm',
    industry: 'next_gen_it',
    industry_confidence: 0.8,
    industry_engine: 'llm',
    tag_engine: 'llm',
    extract_engine: 'gse',
    analyzed_at: '2026-11-01 10:00:00',
    body: null,
    tags: [],
  }
}

describe('CodeRabbit 审查修复：跨模式 stale 与浏览分页失败上下文', () => {
  it('复用旧 payload 跨到浏览模式或反过来失败时，不进入 partial/无结果空态而保持错误态', async () => {
    // 关键词成功 -> 切浏览失败：旧 payload 不能算作浏览结果可渲染
    const first = await mountAt('/search?q=申报')
    expect(first.wrapper.text()).toContain('关于申报 a1 的通知')
    vi.mocked(listArticles).mockRejectedValueOnce(new Error('浏览请求失败'))
    await first.router.push('/search?category=industry_policy')
    await settle()
    expect(first.wrapper.find('.search').attributes('data-state')).toBe('error')
    expect(first.wrapper.text()).toContain('浏览请求失败')
    expect(first.wrapper.text()).not.toContain('刷新失败，显示上次结果')
    expect(first.wrapper.text()).not.toContain('关于申报 a1 的通知')
    expect(first.wrapper.text()).not.toContain('没有找到相关公告')
    first.wrapper.unmount()

    // 浏览成功 -> 切关键词失败：旧 browseItems 不能算作关键词结果可渲染
    vi.mocked(listArticles).mockResolvedValueOnce({
      items: [makeBrowseItem('b1')],
      total: 1,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    const second = await mountAt('/search?category=industry_policy')
    expect(second.wrapper.text()).toContain('浏览公告 b1')
    vi.mocked(searchArticles).mockRejectedValueOnce(new Error('关键词请求失败'))
    await second.router.push('/search?q=申报')
    await settle()
    expect(second.wrapper.find('.search').attributes('data-state')).toBe('error')
    expect(second.wrapper.text()).toContain('关键词请求失败')
    expect(second.wrapper.text()).not.toContain('刷新失败，显示上次结果')
    expect(second.wrapper.text()).not.toContain('浏览公告 b1')
    expect(second.wrapper.text()).not.toContain('没有找到相关公告')
    second.wrapper.unmount()
  })

  it('浏览翻页失败：保留旧页卡片并显示旧页码/旧 URL，重试仍请求失败的目标页', async () => {
    vi.mocked(listArticles)
      .mockResolvedValueOnce({
        items: [makeBrowseItem('p1')],
        total: 25,
        limit: 10,
        offset: 0,
        sort: 'published_desc',
        undatedExcluded: 0,
      })
      .mockRejectedValueOnce(new Error('第 2 页失败'))
      .mockResolvedValueOnce({
        items: [makeBrowseItem('p2')],
        total: 25,
        limit: 10,
        offset: 10,
        sort: 'published_desc',
        undatedExcluded: 0,
      })
    const { wrapper, router } = await mountAt('/search?category=industry_policy')
    expect(wrapper.text()).toContain('浏览公告 p1')
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 3 页')

    wrapper.findComponent(AppPager).vm.$emit('update:page', 2)
    await settle()
    expect(wrapper.find('.search').attributes('data-state')).toBe('partial')
    expect(wrapper.text()).toContain('浏览公告 p1')
    expect(wrapper.text()).toContain('第 2 页失败')
    expect(wrapper.text()).toContain('刷新失败，显示上次结果')
    // 分页器与 URL 必须回到旧页上下文，而不是显示目标页却配旧卡片
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 3 页')
    expect(router.currentRoute.value.query.page).toBeUndefined()
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(listArticles).mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ offset: 10, limit: 10 }),
    )

    await wrapper.find('.search__stale-retry').trigger('click')
    await settle()
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(3)
    expect(vi.mocked(listArticles).mock.calls[2]?.[0]).toEqual(
      expect.objectContaining({ offset: 10, limit: 10 }),
    )
    expect(wrapper.text()).toContain('浏览公告 p2')
    expect(wrapper.text()).not.toContain('浏览公告 p1')
    expect(wrapper.find('.pager__summary').text()).toContain('第 2 / 3 页')
    expect(wrapper.find('.search__stale').exists()).toBe(false)
    expect(router.currentRoute.value.query.page).toBe('2')
  })

  it('浏览切换每页条数失败：分页器保留旧页大小与卡片，重试按目标页大小重发', async () => {
    vi.mocked(listArticles)
      .mockResolvedValueOnce({
        items: [makeBrowseItem('s1')],
        total: 25,
        limit: 10,
        offset: 0,
        sort: 'published_desc',
        undatedExcluded: 0,
      })
      .mockRejectedValueOnce(new Error('改每页失败'))
      .mockResolvedValueOnce({
        items: [makeBrowseItem('s2')],
        total: 25,
        limit: 20,
        offset: 0,
        sort: 'published_desc',
        undatedExcluded: 0,
      })
    const { wrapper, router } = await mountAt('/search?category=industry_policy')
    expect(wrapper.findComponent(AppPager).props('pageSize')).toBe(10)
    expect(wrapper.text()).toContain('浏览公告 s1')

    wrapper.findComponent(AppPager).vm.$emit('update:page-size', 20)
    await settle()
    expect(wrapper.find('.search').attributes('data-state')).toBe('partial')
    expect(wrapper.text()).toContain('浏览公告 s1')
    expect(wrapper.text()).toContain('改每页失败')
    expect(wrapper.findComponent(AppPager).props('pageSize')).toBe(10)
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 3 页')
    expect(router.currentRoute.value.query.size).toBeUndefined()
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(listArticles).mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({ offset: 0, limit: 20 }),
    )

    await wrapper.find('.search__stale-retry').trigger('click')
    await settle()
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(3)
    expect(vi.mocked(listArticles).mock.calls[2]?.[0]).toEqual(
      expect.objectContaining({ offset: 0, limit: 20 }),
    )
    expect(wrapper.text()).toContain('浏览公告 s2')
    expect(wrapper.findComponent(AppPager).props('pageSize')).toBe(20)
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 2 页')
    expect(wrapper.find('.search__stale').exists()).toBe(false)
    expect(router.currentRoute.value.query.size).toBe('20')
  })
})

describe('卡片评分口径', () => {
  it('卡片优先使用 value_score 与 value_band，查询相关度只用于排序', async () => {
    const item = makeItem('a1', 0.95)
    item.relevance_score = 0.7
    item.value_score = 0.86
    item.value_band = 'high'
    vi.mocked(searchArticles).mockResolvedValue(makePayload([item]))

    const { wrapper } = await mountAt('/search?q=申报')

    const card = wrapper.findComponent(ArticleCard)
    expect(card.props('score')).toBe(0.86)
    expect(card.props('valueBand')).toBe('high')
    expect(card.props('summary')).toBe('含申报截止时间与资助额度，信息具体可行动。')
    expect(card.text()).toContain('价值')
    expect(card.text()).not.toContain('相关度')
  })

  it('value_score 缺失时回退 relevance_score', async () => {
    const item = makeItem('a1', 0.95)
    item.relevance_score = 0.72
    vi.mocked(searchArticles).mockResolvedValue(makePayload([item]))

    const { wrapper } = await mountAt('/search?q=申报')

    const card = wrapper.findComponent(ArticleCard)
    expect(card.props('score')).toBe(0.72)
    expect(card.props('summary')).toBe('')
  })
})

describe('页码与筛选状态从 URL 还原', () => {
  it('直达 ?high=1&page=2 时停在第 2 页（S11 回归）', async () => {
    const items = Array.from({ length: 20 }, (_, i) => makeItem('a' + String(i).padStart(2, '0')))
    vi.mocked(searchArticles).mockResolvedValue(makePayload(items))

    const { wrapper, router } = await mountAt('/search?q=申报&high=1&page=2')

    expect(router.currentRoute.value.query.page).toBe('2')
    const summary = wrapper.find('.pager__summary').text().replace(/\s+/g, ' ')
    expect(summary).toContain('第 2 / 2 页')
    // 仅高价值筛选下推服务端 value_band=high，不再发送 min_relevance
    expect(vi.mocked(searchArticles)).toHaveBeenCalledWith(
      '申报',
      expect.objectContaining({ valueBand: 'high' }),
    )
    expect(vi.mocked(searchArticles).mock.calls[0]![1]).not.toHaveProperty('minRelevance')
    // 状态行只报过滤后的总数，不能再出现「过滤前/过滤后」两套数字
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到 20 条高价值结果')
    expect(status).not.toContain('文章相关度')
    expect(status).not.toContain('过滤为')
    // 20 条都 ≥0.8，所以还是 20 条
    expect(wrapper.findAll('.card')).toHaveLength(10)
  })

  it('高价值模式 total 大于实际加载条数时，说明已加载条数与分页口径', async () => {
    const items = Array.from({ length: 20 }, (_, i) => makeItem('a' + String(i).padStart(2, '0')))
    vi.mocked(searchArticles).mockResolvedValue(makePayload(items, { total: 30 }))

    const { wrapper } = await mountAt('/search?q=申报&high=1')

    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到 30 条结果')
    expect(status).toContain('当前已加载 20 条高价值结果')
    expect(status).toContain('分页按已加载条数计算')
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 2 页')
  })

  it('前端已加载过滤优先使用服务端 value_band，而不是百分比阈值', async () => {
    const bandHigh = {
      ...makeItem('band-high', 0.3),
      value_score: 0.3,
      value_band: 'high' as const,
    }
    const bandMedium = {
      ...makeItem('band-medium', 0.95),
      value_score: 0.95,
      value_band: 'medium' as const,
    }
    vi.mocked(searchArticles).mockResolvedValue(makePayload([bandMedium, bandHigh], { total: 1 }))

    const { wrapper } = await mountAt('/search?q=申报&high=1')

    const cards = wrapper.findAll('.card__title')
    expect(cards).toHaveLength(1)
    expect(cards[0]!.text()).toContain('关于申报 band-high 的通知')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到 1 条高价值结果')
  })

  it('页码越界收敛到末页，不显示「没有找到」（S12 回归）', async () => {
    vi.mocked(searchArticles).mockResolvedValue(makePayload([makeItem('a1'), makeItem('a2')]))

    const { wrapper, router } = await mountAt('/search?q=申报&page=9999')

    expect(router.currentRoute.value.query.page).toBeUndefined()
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 1 页')
    expect(wrapper.text()).not.toContain('没有找到相关公告')
  })

  it('无关键词时 URL 里的 high=1 被丢弃，复选框不被锁死（S14 回归）', async () => {
    const { wrapper } = await mountAt('/search?high=1')

    expect(vi.mocked(searchArticles)).not.toHaveBeenCalled()
    const box = wrapper.find<HTMLInputElement>('input[type="checkbox"]')
    expect(box.element.checked).toBe(false)
    // 角标不能计一个「面板里没有可取消项」的条件
    expect(wrapper.find('.adv__count').exists()).toBe(false)
  })
})

describe('自定义区间倒置（S13 回归）', () => {
  it('不发请求，只显示错误提示，不叠加「没有找到」空态', async () => {
    const { wrapper } = await mountAt('/search?q=申报&range=custom&from=2026-11-10&to=2026-11-01')

    expect(vi.mocked(searchArticles)).not.toHaveBeenCalled()
    expect(wrapper.find('.status').text()).toContain('时间范围无效')
    expect(wrapper.find('.adv-error').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('没有找到相关公告')
  })
})

describe('状态行统计口径（N12）', () => {
  it('undated_excluded 与 truncated 都要在状态行说明', async () => {
    vi.mocked(searchArticles).mockResolvedValue(
      makePayload([makeItem('a1')], {
        total: 1,
        returned: 1,
        undated_excluded: 3,
        truncated: true,
      }),
    )

    const { wrapper } = await mountAt('/search?q=申报')
    const status = wrapper.find('.status').text()

    expect(status).toContain('共找到至少 1 条结果')
    expect(status).toContain('另有 3 篇无发布时间未计入')
    expect(status).toContain('候选集已打满 2000 条')
  })

  it('没有无日期条目、也没截断时，不多说一句', async () => {
    const { wrapper } = await mountAt('/search?q=申报')
    const status = wrapper.find('.status').text()

    expect(status).toContain('共找到 1 条结果')
    expect(status).not.toContain('无发布时间')
    expect(status).not.toContain('候选集')
  })
})

describe('清除与筛选状态（S16 / S17 回归）', () => {
  it('清除关键词后 URL 不再残留 high=1，复选框也不会变成「勾选且禁用」（S16）', async () => {
    const { wrapper, router } = await mountAt('/search?q=申报&high=1&category=project_application')
    const boxBefore = wrapper.find<HTMLInputElement>('input[type="checkbox"]')
    expect(boxBefore.element.checked).toBe(true)

    const clearButton = buttonByText(wrapper, '清除')
    expect(clearButton).toBeDefined()
    await clearButton!.trigger('click')
    await settle()

    expect(router.currentRoute.value.query.high).toBeUndefined()
    expect(router.currentRoute.value.query.q).toBeUndefined()
    const boxAfter = wrapper.find<HTMLInputElement>('input[type="checkbox"]')
    expect(boxAfter.element.checked).toBe(false)
  })

  it('时间区间倒置时不渲染分页器，避免「时间范围无效」下方再写「共 0 条」（S17）', async () => {
    const { wrapper } = await mountAt('/search?q=申报&range=custom&from=2026-11-10&to=2026-11-01')

    expect(wrapper.find('.status').text()).toContain('时间范围无效')
    expect(wrapper.find('.pager').exists()).toBe(false)
  })

  it('浏览模式页码越界时回退末页并重取一次（N19）', async () => {
    vi.mocked(listArticles).mockResolvedValue({
      items: [
        {
          article_id: 'b1',
          source: 'ctp_kjb',
          url: 'https://example.com/b1',
          title: '关于申报 b1 的通知',
          published_at: '2026-11-01 09:00:00',
          published_at_utc: '2026-11-01 01:00:00',
          content_length: 1200,
          category: 'project_application',
          category_confidence: 0.9,
          category_engine: 'llm',
          industry: 'next_gen_it',
          industry_confidence: 0.8,
          industry_engine: 'llm',
          tag_engine: 'llm',
          extract_engine: 'llm',
          analyzed_at: '2026-11-01 10:00:00',
          body: null,
          tags: [],
          relevance_score: 0.9,
          relevance_reason: '含申报截止时间与资助额度，信息具体可行动。',
        },
      ],
      total: 5,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })

    const { wrapper, router } = await mountAt('/search?category=other&page=99')

    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    expect(router.currentRoute.value.query.page).toBeUndefined()
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 1 页')
  })
})

describe('输入法键盘行为', () => {
  it('候选词中的 Enter 不选中建议，普通 Enter 才选中', async () => {
    const { wrapper } = await mountAt('/search')
    const input = wrapper.find('#search-input')
    const native = input.element as HTMLInputElement
    await input.setValue('项目')
    await input.trigger('focus')
    await settle()

    native.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle()
    expect(wrapper.find('.suggest__item--active').exists()).toBe(true)

    const imeEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    })
    native.dispatchEvent(imeEnter)
    await settle()
    expect(imeEnter.defaultPrevented).toBe(true)
    expect(vi.mocked(searchArticles)).not.toHaveBeenCalled()
    expect(native.value).toBe('项目')

    native.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await settle()
    expect(vi.mocked(searchArticles)).toHaveBeenCalled()
    expect(vi.mocked(searchArticles).mock.calls[0]![0]).toBe('项目申报')
  })

  it('keyCode 229 的 ArrowDown 仍可导航建议（不被当作输入法确认）', async () => {
    const { wrapper } = await mountAt('/search')
    const input = wrapper.find('#search-input')
    const native = input.element as HTMLInputElement
    await input.setValue('项目')
    await input.trigger('focus')
    await settle()

    const down = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
    })
    Object.defineProperty(down, 'keyCode', { value: 229 })
    native.dispatchEvent(down)
    await settle()
    expect(wrapper.find('.suggest__item--active').exists()).toBe(true)
  })

  it('无建议时普通 Enter 走表单隐式提交仍可检索', async () => {
    vi.mocked(searchArticles).mockResolvedValue(makePayload([]))
    const { wrapper } = await mountAt('/search')
    const input = wrapper.find('#search-input')
    const native = input.element as HTMLInputElement
    await input.setValue('量子计算')
    await input.trigger('focus')
    await settle()
    // 「量子计算」不在热词/历史里，建议列表应为空，Enter 不被建议导航拦截
    expect(wrapper.find('.suggest').exists()).toBe(false)

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    native.dispatchEvent(enter)
    // jsdom 不会因 keydown 自动触发表单提交，这里模拟浏览器对未拦截 Enter 的隐式提交
    if (!enter.defaultPrevented) await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(vi.mocked(searchArticles)).toHaveBeenCalled()
    expect(vi.mocked(searchArticles).mock.calls[0]![0]).toBe('量子计算')
  })
})

describe('检索页：取消在途请求、错误清理与搜索历史隔离', () => {
  it('切换关键词会中止上一请求并忽略迟到响应；卸载中止在途请求', async () => {
    let resolveFirst: (value: SearchPayload) => void = () => {}
    let firstSignal: AbortSignal | undefined
    vi.mocked(searchArticles)
      .mockImplementationOnce((_q, options) => {
        firstSignal = options?.signal
        return new Promise<SearchPayload>((resolve) => {
          resolveFirst = resolve
        })
      })
      .mockResolvedValueOnce(makePayload([makeItem('b1')]))
    const { wrapper } = await mountAt('/search?q=旧词')
    expect(firstSignal).toBeInstanceOf(AbortSignal)
    expect(firstSignal?.aborted).toBe(false)

    const input = wrapper.find('#search-input')
    await input.setValue('新词')
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(firstSignal?.aborted).toBe(true)
    expect(vi.mocked(searchArticles)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(searchArticles).mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    resolveFirst(makePayload([makeItem('old')]))
    await settle()
    expect(wrapper.text()).toContain('关于申报 b1 的通知')
    expect(wrapper.text()).not.toContain('关于申报 old 的通知')

    let resolveThird: (value: SearchPayload) => void = () => {}
    let thirdSignal: AbortSignal | undefined
    vi.mocked(searchArticles).mockImplementationOnce((_q, options) => {
      thirdSignal = options?.signal
      return new Promise<SearchPayload>((resolve) => {
        resolveThird = resolve
      })
    })
    await input.setValue('未完成')
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(thirdSignal?.aborted).toBe(false)
    wrapper.unmount()
    expect(thirdSignal?.aborted).toBe(true)
    resolveThird(makePayload([]))
  })

  it('刷新失败保留旧卡片并标 stale/partial；取消错误不显示为失败', async () => {
    vi.mocked(searchArticles).mockResolvedValueOnce(makePayload([makeItem('a1')]))
    const { wrapper } = await mountAt('/search?q=申报')
    expect(wrapper.text()).toContain('关于申报 a1 的通知')

    vi.mocked(searchArticles).mockRejectedValueOnce(new Error('检索服务不可用'))
    const input = wrapper.find('#search-input')
    await input.setValue('坏词')
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(wrapper.text()).toContain('检索服务不可用')
    // 新需求：失败时保留上次结果并标 partial，由横幅提示「刷新失败，显示上次结果」
    expect(wrapper.text()).toContain('关于申报 a1 的通知')
    expect(wrapper.text()).toContain('刷新失败，显示上次结果')
    expect(wrapper.find('.search').attributes('data-state')).toBe('partial')
    expect(wrapper.find('.search__stale-retry').exists()).toBe(true)

    vi.mocked(searchArticles).mockRejectedValueOnce(
      new HttpError(0, '请求已取消', { machineCode: 'canceled' }),
    )
    await input.setValue('取消词')
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(wrapper.text()).not.toContain('请求已取消')
    expect(wrapper.text()).not.toContain('检索服务不可用')
  })

  it('词表/来源/行业加载失败不阻塞检索页渲染', async () => {
    vi.mocked(listTags).mockRejectedValue(new Error('tags down'))
    vi.mocked(listSources).mockRejectedValue(new Error('sources down'))
    vi.mocked(listIndustries).mockRejectedValue(new Error('industries down'))
    const { wrapper } = await mountAt('/search')
    expect(wrapper.text()).toContain('信息检索')
    expect(wrapper.find('.searchbox').exists()).toBe(true)
  })

  it('搜索历史按用户命名空间读写：A 的词在 B 登录后不可见，清空只清当前用户', async () => {
    localStorage.setItem(
      STORAGE_KEYS.AUTH_USER,
      JSON.stringify({ id: 1, username: 'alice', role: 'user' }),
    )
    vi.mocked(searchArticles).mockResolvedValue(makePayload([makeItem('a1')]))
    const first = await mountAt('/search?q=甲方专属关键词')
    expect(JSON.parse(localStorage.getItem(searchHistoryKey(1)) ?? '[]')).toEqual([
      '甲方专属关键词',
    ])
    expect(first.wrapper.find('.history').exists()).toBe(true)
    first.wrapper.unmount()

    localStorage.setItem(
      STORAGE_KEYS.AUTH_USER,
      JSON.stringify({ id: 2, username: 'bob', role: 'user' }),
    )
    const second = await mountAt('/search')
    // B 没有历史：不显示 A 的搜索词
    expect(second.wrapper.find('.history').exists()).toBe(false)
    expect(second.wrapper.text()).not.toContain('甲方专属关键词')
    const input = second.wrapper.find('#search-input')
    await input.setValue('补贴')
    await second.wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(JSON.parse(localStorage.getItem(searchHistoryKey(2)) ?? '[]')).toEqual(['补贴'])
    expect(JSON.parse(localStorage.getItem(searchHistoryKey(1)) ?? '[]')).toEqual([
      '甲方专属关键词',
    ])
    // 清空历史只清 B 的命名空间
    const clearButton = second.wrapper
      .findAll('button')
      .find((node) => node.text().includes('清空历史'))
    expect(clearButton).toBeTruthy()
    await clearButton!.trigger('click')
    expect(JSON.parse(localStorage.getItem(searchHistoryKey(2)) ?? '[]')).toEqual([])
    expect(JSON.parse(localStorage.getItem(searchHistoryKey(1)) ?? '[]')).toEqual([
      '甲方专属关键词',
    ])
  })

  it('浏览模式切换筛选时中止上一笔列表请求，卸载也会取消', async () => {
    let resolveFirst: (value: {
      items: []
      total: number
      limit: number
      offset: number
      sort: 'published_desc'
      undatedExcluded: number
    }) => void = () => {}
    let firstSignal: AbortSignal | undefined
    vi.mocked(listArticles)
      .mockImplementationOnce((options) => {
        firstSignal = options?.signal
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      })
      .mockResolvedValue({
        items: [],
        total: 0,
        limit: 10,
        offset: 0,
        sort: 'published_desc',
        undatedExcluded: 0,
      })
    const { wrapper, router } = await mountAt('/search?category=industry_policy')
    expect(firstSignal).toBeInstanceOf(AbortSignal)
    await router.push('/search?category=other')
    await settle()
    expect(firstSignal?.aborted).toBe(true)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    resolveFirst({
      items: [],
      total: 0,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    await settle()

    let resolveThird: (value: {
      items: []
      total: number
      limit: number
      offset: number
      sort: 'published_desc'
      undatedExcluded: number
    }) => void = () => {}
    let thirdSignal: AbortSignal | undefined
    vi.mocked(listArticles).mockImplementationOnce((options) => {
      thirdSignal = options?.signal
      return new Promise((resolve) => {
        resolveThird = resolve
      })
    })
    await router.push('/search?category=funding_subsidy')
    await settle()
    expect(thirdSignal?.aborted).toBe(false)
    wrapper.unmount()
    expect(thirdSignal?.aborted).toBe(true)
    resolveThird({
      items: [],
      total: 0,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
  })
})

function lastSearchOptions(): Record<string, unknown> | undefined {
  const calls = vi.mocked(searchArticles).mock.calls
  return calls[calls.length - 1]?.[1] as Record<string, unknown> | undefined
}

describe('检索页交互：高级筛选与分页', () => {
  it('分类/来源/行业/自定义时间/排序/高价值/重置筛选都落到请求参数并支持取消', async () => {
    vi.mocked(listSources).mockResolvedValue([
      {
        source: 'ctp_kjb',
        source_filter: 'ctp_kjb',
        count: 7,
        avg_confidence: null,
        latest_published_at: null,
      },
    ])
    vi.mocked(listIndustries).mockResolvedValue([
      {
        id: 'next_gen_it',
        name: '新一代信息技术',
        description: '',
        keywords: [],
        article_count: 5,
      },
    ])
    vi.mocked(searchArticles).mockResolvedValue(
      makePayload(Array.from({ length: 15 }, (_, index) => makeItem('r' + index))),
    )
    const { wrapper } = await mountAt('/search?q=申报')
    const toggle = wrapper.find('.adv__toggle')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    const findButton = (scope: string, label: string) =>
      wrapper.findAll(scope + ' button').find((node) => node.text().includes(label))

    // 分类：选中 -> 再点取消 -> 多选后清除分类
    await findButton('.filters', '项目申报')!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.categories).toEqual(['project_application'])
    await findButton('.filters', '项目申报')!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.categories).toEqual([])

    await findButton('.filters', '行业政策')!.trigger('click')
    await settle()
    await findButton('.filters', '项目申报')!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.categories).toEqual(['industry_policy', 'project_application'])
    await wrapper
      .findAll('button')
      .find((node) => node.text().includes('清除分类'))!
      .trigger('click')
    await settle()
    expect(lastSearchOptions()?.categories).toEqual([])

    // 发布单位：按 source_filter 选中与取消
    const sourceButton = wrapper
      .findAll('.adv-panel button')
      .find((node) => node.text().includes('长春高新区'))
    expect(sourceButton).toBeTruthy()
    await sourceButton!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.sources).toEqual(['ctp_kjb'])
    await sourceButton!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.sources).toEqual([])

    // 行业：单选、再次点击取消，摘要显示中文名
    const industryButton = wrapper
      .findAll('.adv-panel button')
      .find((node) => node.text().includes('新一代信息技术'))
    expect(industryButton).toBeTruthy()
    await industryButton!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.industries).toEqual(['next_gen_it'])
    expect(wrapper.find('.adv__summary').text()).toContain('行业 新一代信息技术')
    await industryButton!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.industries).toEqual([])

    // 时间：自定义日期（再次点自定义空区间不发请求）与快捷近 7 天
    await findButton('.adv-panel', '自定义')!.trigger('click')
    await settle()
    const callsBeforeRepeat = vi.mocked(searchArticles).mock.calls.length
    await findButton('.adv-panel', '自定义')!.trigger('click')
    await settle()
    expect(vi.mocked(searchArticles).mock.calls.length).toBe(callsBeforeRepeat)
    const pickers = wrapper.findAllComponents({ name: 'ElDatePicker' })
    expect(pickers).toHaveLength(2)
    pickers[0]!.vm.$emit('update:modelValue', '2026-11-01')
    pickers[0]!.vm.$emit('change', '2026-11-01')
    pickers[1]!.vm.$emit('update:modelValue', '2026-11-15')
    pickers[1]!.vm.$emit('change', '2026-11-15')
    await settle()
    expect(lastSearchOptions()?.publishedFrom).toBe('2026-11-01')
    expect(lastSearchOptions()?.publishedTo).toBe('2026-11-15')
    expect(wrapper.find('.adv__summary').text()).toContain('时间 2026-11-01 至 2026-11-15')
    await findButton('.adv-panel', '近 7 天')!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.publishedFrom).toBeTruthy()
    expect(lastSearchOptions()?.publishedTo).toBeTruthy()

    // 排序与高价值
    await findButton('.adv-panel', '最新发布')!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.sort).toBe('published_desc')
    const highInput = wrapper.find('.adv-panel .el-checkbox input')
    await highInput.setValue(true)
    await settle()
    expect(lastSearchOptions()?.valueBand).toBe('high')
    await highInput.setValue(false)
    await settle()
    expect(lastSearchOptions()?.valueBand).toBeUndefined()

    // 分页（检索模式本地分页）
    await findButton('.adv-panel', '最新发布')!.trigger('click')
    await settle()
    const pager = wrapper.findComponent(AppPager)
    pager.vm.$emit('update:page', 2)
    await settle()
    expect(wrapper.find('.pager__summary').text()).toContain('第 2 / 2 页')
    pager.vm.$emit('update:page-size', 20)
    await settle()
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 1 页')

    // 重置筛选清空全部高级条件（关键词保留）
    await findButton('.adv-panel', '最新发布')!.trigger('click')
    await settle()
    await highInput.setValue(true)
    await settle()
    const reset = wrapper.findAll('button').find((node) => node.text().includes('重置筛选'))
    expect(reset).toBeTruthy()
    await reset!.trigger('click')
    await settle()
    expect(lastSearchOptions()?.categories).toEqual([])
    expect(lastSearchOptions()?.sources).toEqual([])
    expect(lastSearchOptions()?.industries).toEqual([])
    expect(lastSearchOptions()?.valueBand).toBeUndefined()
    expect(lastSearchOptions()?.sort).toBe('relevance')
    expect(wrapper.find('.adv__summary').exists()).toBe(false)
  })

  it('浏览模式：服务端分页/分页大小、多选收敛提示、切回无筛选、摘要只含起/止一端', async () => {
    vi.mocked(listArticles).mockResolvedValue({
      items: [
        {
          article_id: 'browse-1',
          source: 'ctp_kjb',
          url: 'https://example.com/browse-1',
          title: '浏览模式公告',
          published_at: '2026-11-01 09:00:00',
          published_at_utc: '2026-11-01 01:00:00',
          content_length: 800,
          category: 'industry_policy',
          category_confidence: 0.8,
          category_engine: 'llm',
          industry: 'next_gen_it',
          industry_confidence: 0.8,
          industry_engine: 'llm',
          tag_engine: 'llm',
          extract_engine: 'gse',
          analyzed_at: '2026-11-01 10:00:00',
          body: null,
          tags: [],
        },
      ],
      total: 100,
      limit: 20,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 2,
    })
    const { wrapper } = await mountAt('/search?category=industry_policy&range=7d&size=20')
    expect(vi.mocked(listArticles)).toHaveBeenLastCalledWith(
      expect.objectContaining({
        category: 'industry_policy',
        limit: 20,
        offset: 0,
        sort: 'published_desc',
      }),
    )
    expect(wrapper.find('.status').text()).toContain('另有 2 篇无发布时间未计入')
    expect(wrapper.find('.adv__summary').text()).toContain('时间')

    const pager = wrapper.findComponent(AppPager)
    vi.mocked(listArticles).mockClear()
    pager.vm.$emit('update:page', 2)
    await settle()
    expect(vi.mocked(listArticles)).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 20 }),
    )
    wrapper.findComponent(AppPager).vm.$emit('update:page-size', 50)
    await settle()
    expect(vi.mocked(listArticles)).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 50, offset: 0 }),
    )

    // 浏览模式多选：收敛为最后点击的一个并显示提示；再点同一个取消分类
    const projectTab = wrapper
      .findAll('.filters button')
      .find((node) => node.text().includes('项目申报'))
    await projectTab!.trigger('click')
    await settle()
    expect(wrapper.find('.cat-hint').text()).toContain('浏览模式一次只看一个大类')
    expect(lastSearchOptions()).toBeUndefined()
    expect(vi.mocked(listArticles)).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: 'project_application' }),
    )
    await projectTab!.trigger('click')
    await settle()
    expect(wrapper.find('.cat-hint').exists()).toBe(false)
    expect(wrapper.find('.status').text()).toContain('输入关键词开始检索')

    // 仅起始日期 / 仅结束日期的摘要分支
    const onlyFrom = await mountAt('/search?q=测试&range=custom&from=2026-11-01')
    expect(onlyFrom.wrapper.find('.status').text()).toContain('时间 2026-11-01 起')
    const onlyTo = await mountAt('/search?q=测试&range=custom&to=2026-11-30')
    expect(onlyTo.wrapper.find('.status').text()).toContain('时间截至 2026-11-30')
  })
})

describe('检索页交互：搜索建议、历史/热词、清除与失败重试', () => {
  it('建议支持键盘上下/Esc/Enter、鼠标 hover 与 mousedown、失焦关闭、建议数量上限与去重', async () => {
    localStorage.setItem(searchHistoryKey(null), JSON.stringify(['项目申报', '项目历史', 123]))
    vi.mocked(searchArticles).mockResolvedValue(makePayload([makeItem('a1')]))
    const { wrapper } = await mountAt('/search')
    // 坏字段被过滤，只保留字符串历史
    const input = wrapper.find('#search-input')
    await input.trigger('focus')
    await input.setValue('项目')
    await settle()
    const suggest = wrapper.find('.suggest')
    expect(suggest.exists()).toBe(true)
    expect(suggest.findAll('.suggest__item').length).toBeLessThanOrEqual(8)

    const fire = (key: string) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      input.element.dispatchEvent(event)
      return event
    }
    // 无选中时按 ↑ 落到最后一项；再按 ↑ 向前循环；↓ 向后循环
    fire('ArrowUp')
    await settle()
    expect(wrapper.find('.suggest__item--active').exists()).toBe(true)
    fire('ArrowUp')
    await settle()
    fire('ArrowDown')
    await settle()
    // Esc 关闭建议
    fire('Escape')
    await settle()
    expect(wrapper.find('.suggest').exists()).toBe(false)

    // 重新输入后打开建议，Enter 选中高亮项
    await input.setValue('项目')
    await settle()
    fire('ArrowDown')
    await settle()
    const enter = fire('Enter')
    expect(enter.defaultPrevented).toBe(true)
    await settle()
    expect(vi.mocked(searchArticles)).toHaveBeenCalled()

    // 鼠标 hover 与点选建议
    await input.setValue('资金')
    await settle()
    const item = wrapper.find('.suggest__item')
    expect(item.exists()).toBe(true)
    await item.trigger('mouseenter')
    await item.trigger('mousedown')
    await settle()
    expect(vi.mocked(searchArticles).mock.calls.at(-1)?.[0]).not.toBe('资金')

    // 失焦：relatedTarget 在建议列表内不关闭；在外/为空才关闭
    await input.setValue('项目')
    await settle()
    const suggestionEl = wrapper.find('.suggest__item').element as HTMLElement
    input.element.dispatchEvent(new FocusEvent('blur', { relatedTarget: suggestionEl }))
    await settle()
    expect(wrapper.find('.suggest').exists()).toBe(true)
    input.element.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }))
    await settle()
    expect(wrapper.find('.suggest').exists()).toBe(false)
  })

  it('点击历史/热词立即检索；清除关键词复位；失败后点击重试恢复', async () => {
    localStorage.setItem(searchHistoryKey(null), JSON.stringify(['历史词条']))
    vi.mocked(searchArticles).mockResolvedValue(makePayload([makeItem('a1')]))
    const { wrapper, router } = await mountAt('/search')
    const historyButton = wrapper.find('.history button')
    await historyButton.trigger('click')
    await settle()
    expect(vi.mocked(searchArticles).mock.calls.at(-1)?.[0]).toBe('历史词条')
    expect(router.currentRoute.value.query.q).toBe('历史词条')

    const hotButton = wrapper.find('.hot button')
    await hotButton.trigger('click')
    await settle()
    expect(vi.mocked(searchArticles).mock.calls.at(-1)?.[0]).toBe('项目申报')

    // 清除关键词：请求被作废、URL q 被移除、回到初始空态
    const clearButton = wrapper
      .findAll('.searchbox button')
      .find((node) => node.text().trim() === '清除')
    expect(clearButton).toBeTruthy()
    await clearButton!.trigger('click')
    await settle()
    expect(router.currentRoute.value.query.q).toBeUndefined()
    expect(wrapper.text()).toContain('输入关键词开始检索')

    // 失败后展示错误卡片与重试按钮，点击重试恢复
    vi.mocked(searchArticles).mockRejectedValueOnce(new Error('检索后端不可用'))
    const input = wrapper.find('#search-input')
    await input.setValue('重试词')
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(wrapper.text()).toContain('检索后端不可用')
    const retry = wrapper.findAll('button').find((node) => node.text().includes('重试'))
    expect(retry).toBeTruthy()
    await retry!.trigger('click')
    await settle()
    expect(wrapper.text()).not.toContain('检索后端不可用')
    expect(wrapper.text()).toContain('关于申报 a1 的通知')
  })

  it('损坏的历史 JSON 不崩溃；浏览模式空结果与重置提示可操作', async () => {
    localStorage.setItem(searchHistoryKey(null), JSON.stringify({ bad: true }))
    vi.mocked(listArticles).mockResolvedValue({
      items: [],
      total: 0,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    const { wrapper } = await mountAt('/search?category=industry_policy')
    expect(wrapper.find('.history').exists()).toBe(false)
    expect(wrapper.text()).toContain('没有找到相关公告')
  })
})

describe('WP5 检索词表块独立错误/重试与 stale 重试', () => {
  it('tags/sources/industries 任一失败可独立重试，不阻塞检索页', async () => {
    vi.mocked(listTags)
      .mockRejectedValueOnce(new Error('tags down'))
      .mockResolvedValueOnce([
        { id: 't1', name: '标签一', group: 'g', keywords: [], article_count: 1 },
      ])
    vi.mocked(listSources)
      .mockRejectedValueOnce(new Error('sources down'))
      .mockResolvedValueOnce([
        { source: 'ctp_kjb', count: 1, avg_confidence: 1, latest_published_at: null },
      ])
    vi.mocked(listIndustries)
      .mockRejectedValueOnce(new Error('industries down'))
      .mockResolvedValueOnce([
        { id: 'it', name: '信息技术', description: '', keywords: [], article_count: 1 },
      ])
    const { wrapper } = await mountAt('/search')
    expect(wrapper.text()).toContain('标签词表加载失败')
    expect(wrapper.text()).toContain('发布单位加载失败')
    expect(wrapper.text()).toContain('行业领域加载失败')
    const buttons = wrapper.findAll('.adv-meta-retry')
    expect(buttons.length).toBeGreaterThanOrEqual(3)
    for (const button of buttons) {
      await button.trigger('click')
      await flushPromises()
    }
    expect(wrapper.text()).not.toContain('标签词表加载失败')
    expect(wrapper.text()).not.toContain('发布单位加载失败')
    expect(wrapper.text()).not.toContain('行业领域加载失败')
    expect(wrapper.text()).toContain('信息技术')
  })

  it('刷新失败后点重试可恢复新结果并清除 stale 提示', async () => {
    vi.mocked(searchArticles)
      .mockResolvedValueOnce(makePayload([makeItem('old')]))
      .mockRejectedValueOnce(new Error('暂时不可用'))
      .mockResolvedValueOnce(makePayload([makeItem('fresh')]))
    const { wrapper } = await mountAt('/search?q=申报')
    expect(wrapper.text()).toContain('关于申报 old 的通知')
    const input = wrapper.find('#search-input')
    await input.setValue('新词')
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(wrapper.text()).toContain('关于申报 old 的通知')
    expect(wrapper.find('.search__stale-retry').exists()).toBe(true)
    await wrapper.find('.search__stale-retry').trigger('click')
    await settle()
    expect(wrapper.text()).toContain('关于申报 fresh 的通知')
    expect(wrapper.text()).not.toContain('刷新失败，显示上次结果')
  })
})

describe('SearchView 静态审查修复：浏览模式遵循 total_scope / has_more', () => {
  it('精确总数、下界+更多页、旧服务缺失口径分别展示并传给分页器', async () => {
    vi.mocked(listArticles).mockResolvedValueOnce({
      items: [makeBrowseItem('x1')],
      total: 25,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
      totalScope: 'exact',
      hasMore: false,
    })
    const exact = await mountAt('/search?category=industry_policy')
    expect(exact.wrapper.find('.status').text()).toContain('共 25 篇文章')
    expect(exact.wrapper.find('.pager__summary').text()).toContain('第 1 / 3 页')
    expect(exact.wrapper.findComponent(AppPager).props('totalScope')).toBe('exact')
    expect(exact.wrapper.findComponent(AppPager).props('hasMore')).toBe(false)
    exact.wrapper.unmount()

    vi.mocked(listArticles).mockResolvedValueOnce({
      items: [makeBrowseItem('x2')],
      total: 25,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
      totalScope: 'lower_bound',
      hasMore: true,
    })
    const lower = await mountAt('/search?category=industry_policy')
    expect(lower.wrapper.find('.status').text()).toContain('至少 25 篇文章')
    expect(lower.wrapper.find('.status').text()).not.toContain('总数未确认')
    expect(lower.wrapper.find('.pager__summary').text()).toContain('第 1 / 4 页')
    expect(lower.wrapper.findComponent(AppPager).props('totalScope')).toBe('lower_bound')
    expect(lower.wrapper.findComponent(AppPager).props('hasMore')).toBe(true)
    lower.wrapper.unmount()

    vi.mocked(listArticles).mockResolvedValueOnce({
      items: [makeBrowseItem('x3')],
      total: 25,
      limit: 10,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    const legacy = await mountAt('/search?category=industry_policy')
    expect(legacy.wrapper.find('.status').text()).toContain('至少 25 篇文章（总数未确认）')
    expect(legacy.wrapper.find('.pager__summary').text()).toContain('第 1 / 3 页')
    expect(legacy.wrapper.findComponent(AppPager).props('totalScope')).toBeUndefined()
    legacy.wrapper.unmount()
  })
})

describe('SearchView 静态审查修复：加载中再次提交 latest-wins', () => {
  it('加载中回车提交新关键词：旧请求被取消，新查询与结果不被吞掉', async () => {
    let resolveFirst: (value: ReturnType<typeof makePayload>) => void = () => {}
    let firstSignal: AbortSignal | undefined
    vi.mocked(searchArticles)
      .mockImplementationOnce((_q, options) => {
        firstSignal = options?.signal
        return new Promise((resolve) => {
          resolveFirst = resolve
        })
      })
      .mockResolvedValueOnce(makePayload([makeItem('fresh')]))
    const { wrapper, router } = await mountAt('/search')
    const input = wrapper.find('#search-input')
    const native = input.element as HTMLInputElement
    await input.setValue('旧词')
    const firstEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    native.dispatchEvent(firstEnter)
    await settle()
    expect(firstEnter.defaultPrevented).toBe(true)
    expect(vi.mocked(searchArticles)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(searchArticles).mock.calls[0]?.[0]).toBe('旧词')
    const submit = wrapper.find('.searchbox__submit')
    expect(submit.attributes('disabled')).toBeUndefined()
    expect(submit.attributes('aria-busy')).toBe('true')
    expect(submit.text()).toContain('检索中')

    await input.setValue('新词')
    native.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await settle()
    expect(firstSignal?.aborted).toBe(true)
    expect(vi.mocked(searchArticles)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(searchArticles).mock.calls[1]?.[0]).toBe('新词')
    expect(router.currentRoute.value.query.q).toBe('新词')
    expect(wrapper.text()).toContain('关于申报 fresh 的通知')

    resolveFirst(makePayload([makeItem('stale')]))
    await settle()
    expect(wrapper.text()).not.toContain('关于申报 stale 的通知')
    expect(router.currentRoute.value.query.q).toBe('新词')
  })
})
