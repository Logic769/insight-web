/**
 * 单元测试：分类浏览页（src/views/CategoryView.vue）。
 *
 * 这些用例盯住三件容易「静默出错」的事：
 * 1. Tab 与后端大类的映射（映射错了页面照样渲染，只是数据不对）；
 * 2. 筛选条件是否真的落到同一组请求参数里（漏拼参数 = 筛了没效果）；
 * 3. 竞态守卫（先发后到的响应必须丢弃，否则筛选条件的切换会显示旧数据）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { ArticleListItem, ArticleListPage } from '@/api/articles'
import ArticleCard from '@/components/ArticleCard.vue'
import { HttpError } from '@/api/http'

vi.mock('@/api/articles', () => ({ listArticles: vi.fn() }))
vi.mock('@/api/sources', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/sources')>()),
  listSources: vi.fn(),
}))
vi.mock('@/api/industries', () => ({ listIndustries: vi.fn() }))

const { listArticles } = await import('@/api/articles')
const { listSources } = await import('@/api/sources')
const { listIndustries } = await import('@/api/industries')
const CategoryView = (await import('@/views/CategoryView.vue')).default

const Blank = { template: '<div />' }

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/category', name: 'category', component: Blank },
      { path: '/article/:id', name: 'article', component: Blank },
    ],
  })
}

function makeItem(id: string, overrides: Partial<ArticleListItem> = {}): ArticleListItem {
  return {
    article_id: id,
    source: 'ctp_kjb',
    url: 'https://example.com/' + id,
    title: '标题 ' + id,
    published_at: '2026-11-01 09:00:00',
    published_at_utc: '2026-11-01 01:00:00',
    content_length: 1000,
    category: 'industry_policy',
    category_confidence: 0.81,
    category_engine: 'llm',
    industry: 'next_gen_it',
    industry_confidence: 0.8,
    industry_engine: 'llm',
    tag_engine: 'llm',
    extract_engine: 'gne',
    analyzed_at: '2026-11-01 10:00:00',
    body: null,
    tags: [],
    ...overrides,
  }
}

function makePage(items: ArticleListItem[], total = items.length): ArticleListPage {
  return {
    items,
    total,
    limit: 10,
    offset: 0,
    sort: 'published_desc',
    undatedExcluded: 0,
  }
}

const callUrls = (): string[] => vi.mocked(listArticles).mock.calls.map((call) => String(call[0]))
const lastOptions = (): Record<string, unknown> => {
  const calls = vi.mocked(listArticles).mock.calls
  return (calls[calls.length - 1][0] ?? {}) as Record<string, unknown>
}

async function mountPage() {
  const router = makeRouter()
  await router.push('/category')
  await router.isReady()
  const wrapper = mount(CategoryView, { global: { plugins: [router] } })
  await flushPromises()
  return { wrapper, router }
}

/** 找到文案匹配的按钮（Tab / chip 都是 button） */
function buttonByText(wrapper: Awaited<ReturnType<typeof mountPage>>['wrapper'], text: string) {
  return wrapper.findAll('button').find((node) => node.text().trim().startsWith(text))
}

beforeEach(() => {
  vi.mocked(listArticles).mockReset()
  vi.mocked(listSources).mockReset()
  vi.mocked(listIndustries).mockReset()
  vi.mocked(listArticles).mockResolvedValue(makePage([makeItem('a1')]))
  vi.mocked(listSources).mockResolvedValue([])
  vi.mocked(listIndustries).mockResolvedValue([])
})

describe('分类 Tab', () => {
  it('四个 Tab 的文案与顺序符合规范', async () => {
    const { wrapper } = await mountPage()
    const labels = wrapper.findAll('.tab').map((node) => node.text().trim())
    expect(labels).toEqual(['政策类', '项目申报类', '资金奖补类', '全部'])
  })

  it('点「政策类」按 industry_policy 查询，点「全部」不带 category', async () => {
    const { wrapper } = await mountPage()

    await buttonByText(wrapper, '政策类')!.trigger('click')
    await flushPromises()
    expect(lastOptions().category).toBe('industry_policy')

    await buttonByText(wrapper, '全部')!.trigger('click')
    await flushPromises()
    expect(lastOptions().category).toBeUndefined()
  })

  it('二级「大类」chip 能直达人才申报，此时四个 Tab 都不高亮', async () => {
    const { wrapper } = await mountPage()

    await buttonByText(wrapper, '人才申报')!.trigger('click')
    await flushPromises()
    expect(lastOptions().category).toBe('talent_application')
    expect(wrapper.findAll('.tab--active')).toHaveLength(0)
  })

  it('点 Tab 会同步大类 chip 的选中态', async () => {
    const { wrapper } = await mountPage()
    await buttonByText(wrapper, '资金奖补类')!.trigger('click')
    await flushPromises()
    const activeChips = wrapper.findAll('.chip--active').map((node) => node.text().trim())
    expect(activeChips).toContain('资金补贴')
  })
})

describe('二级筛选叠加', () => {
  it('时间范围 + 发布单位 + 排序同时进同一组参数', async () => {
    vi.mocked(listSources).mockResolvedValue([
      {
        source: 'ctp_kjb',
        count: 3,
        avg_confidence: 0.8,
        latest_published_at: '2026-11-01 09:00:00',
      },
    ])
    const { wrapper } = await mountPage()
    await flushPromises()

    await buttonByText(wrapper, '近 7 天')!.trigger('click')
    await flushPromises()
    await buttonByText(wrapper, '长春高新区')!.trigger('click')
    await flushPromises()

    const options = lastOptions()
    // 日期必须是本地日（含今天往前数 6 天），不能是 toISOString 的 UTC 日
    const today = new Date()
    const expectedTo =
      String(today.getFullYear()) +
      '-' +
      String(today.getMonth() + 1).padStart(2, '0') +
      '-' +
      String(today.getDate()).padStart(2, '0')
    expect(options.publishedTo).toBe(expectedTo)
    expect(options.publishedFrom).toBeTruthy()
    expect(options.sources).toEqual(['ctp_kjb'])
    expect(options.sort).toBe('published_desc')
  })

  it('发布单位是多选：再点一次取消', async () => {
    vi.mocked(listSources).mockResolvedValue([
      { source: 'ctp_kjb', count: 3, avg_confidence: 0.8, latest_published_at: null },
      { source: 'ndrc_tz', count: 2, avg_confidence: 0.6, latest_published_at: null },
    ])
    const { wrapper } = await mountPage()
    await flushPromises()

    await buttonByText(wrapper, '长春高新区')!.trigger('click')
    await flushPromises()
    await buttonByText(wrapper, '国家发展改革委')!.trigger('click')
    await flushPromises()
    expect(lastOptions().sources).toEqual(['ctp_kjb', 'ndrc_tz'])

    await buttonByText(wrapper, '长春高新区')!.trigger('click')
    await flushPromises()
    expect(lastOptions().sources).toEqual(['ndrc_tz'])
  })

  it('行业领域单选：选中落到 industry 参数，再点一次取消', async () => {
    vi.mocked(listIndustries).mockResolvedValue([
      {
        id: 'next_gen_it',
        name: '新一代信息技术',
        description: '集成电路、人工智能',
        keywords: ['人工智能'],
        article_count: 112,
      },
    ])
    const { wrapper } = await mountPage()
    await flushPromises()

    await buttonByText(wrapper, '新一代信息技术')!.trigger('click')
    await flushPromises()
    expect(lastOptions().industry).toBe('next_gen_it')

    await buttonByText(wrapper, '新一代信息技术')!.trigger('click')
    await flushPromises()
    expect(lastOptions().industry).toBeUndefined()
  })

  it('自定义时间范围倒置时不发请求并给出提示', async () => {
    const { wrapper } = await mountPage()
    await buttonByText(wrapper, '自定义')!.trigger('click')
    await flushPromises()
    const dateInputs = wrapper.findAllComponents({ name: 'ElDatePicker' })
    expect(dateInputs).toHaveLength(2)
    dateInputs[0]!.vm.$emit('update:modelValue', '2026-11-10')
    dateInputs[0]!.vm.$emit('change', '2026-11-10')
    await flushPromises()
    // 只填开始日期是合法区间，会正常取数；把结束日期改成更早的倒置值后不得再发任何请求
    const callsBefore = vi.mocked(listArticles).mock.calls.length
    dateInputs[1]!.vm.$emit('update:modelValue', '2026-11-01')
    dateInputs[1]!.vm.$emit('change', '2026-11-01')
    await flushPromises()

    expect(wrapper.find('.adv-error').exists()).toBe(true)
    expect(wrapper.findAll('.card')).toHaveLength(0)
    expect(vi.mocked(listArticles).mock.calls.length).toBe(callsBefore)
    for (const call of vi.mocked(listArticles).mock.calls) {
      const opts = (call[0] ?? {}) as Record<string, unknown>
      expect(String(opts.published_from ?? '') <= String(opts.published_to ?? '')).toBe(true)
    }
  })
})

describe('排序与分页', () => {
  it('四种排序映射到后端的 sort 值', async () => {
    const { wrapper } = await mountPage()
    for (const [label, value] of [
      ['发布时间 ↑', 'published_asc'],
      ['价值 ↓', 'value_score_desc'],
      ['价值 ↑', 'value_score_asc'],
      ['发布时间 ↓', 'published_desc'],
    ] as const) {
      await buttonByText(wrapper, label)!.trigger('click')
      await flushPromises()
      expect(lastOptions().sort).toBe(value)
    }
  })

  it('卡片使用文章价值分与档位，只有高价值才带要素摘要', async () => {
    vi.mocked(listArticles).mockResolvedValue(
      makePage([
        makeItem('high', {
          value_score: 0.9,
          value_band: 'high',
          relevance_reason: '截止 2026-11-30，补贴 50 万。',
        }),
        makeItem('band-medium', {
          value_score: 0.95,
          value_band: 'medium',
          relevance_reason: '一般性政策动态。',
        }),
        makeItem('fallback', {
          relevance_score: 0.82,
          relevance_reason: '回退分数达到高价值。',
        }),
      ]),
    )
    const { wrapper } = await mountPage()
    const cards = wrapper.findAllComponents(ArticleCard)
    expect(cards[0]!.props('score')).toBe(0.9)
    expect(cards[0]!.props('valueBand')).toBe('high')
    expect(cards[0]!.props('summary')).toContain('截止 2026-11-30')
    // 档位优先于分数阈值：value_score 很高但服务端档位是 medium，仍不展示摘要
    expect(cards[1]!.props('score')).toBe(0.95)
    expect(cards[1]!.props('valueBand')).toBe('medium')
    expect(cards[1]!.props('summary')).toBe('')
    // 新字段缺失时回退 relevance_score
    expect(cards[2]!.props('score')).toBe(0.82)
    expect(cards[2]!.props('valueBand')).toBeNull()
    expect(cards[2]!.props('summary')).toContain('回退分数达到高价值')
  })

  it('默认每页 10 条，切到 20 条后回到第 1 页并带上 offset', async () => {
    vi.mocked(listArticles).mockResolvedValue(makePage([makeItem('a1')], 120))
    const { wrapper } = await mountPage()
    expect(vi.mocked(listArticles).mock.calls[0][0]?.limit).toBe(10)

    const pageThree = wrapper.findAll('.el-pager li').find((node) => node.text() === '3')
    await pageThree!.trigger('click')
    await flushPromises()
    expect(lastOptions().offset).toBe(20)

    await wrapper.findComponent({ name: 'ElPagination' }).vm.$emit('size-change', 20)
    await flushPromises()
    expect(lastOptions().limit).toBe(20)
    expect(lastOptions().offset).toBe(0)
  })
})

describe('三态与 URL', () => {
  it('空结果显示空状态并带「重置筛选」', async () => {
    const { wrapper } = await mountPage()
    await buttonByText(wrapper, '政策类')!.trigger('click')
    vi.mocked(listArticles).mockResolvedValue(makePage([], 0))
    await buttonByText(wrapper, '近 30 天')!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('没有符合条件的公告')
    const reset = wrapper.findAll('button').find((node) => node.text().includes('重置筛选'))
    expect(reset).toBeTruthy()

    await reset!.trigger('click')
    await flushPromises()
    expect(lastOptions().category).toBeUndefined()
    expect(lastOptions().publishedFrom).toBeUndefined()
  })

  it('加载失败展示错误态与重试', async () => {
    vi.mocked(listArticles).mockRejectedValue(new Error('网络断了'))
    const { wrapper } = await mountPage()
    expect(wrapper.text()).toContain('公告加载失败')

    vi.mocked(listArticles).mockResolvedValue(makePage([makeItem('a1')]))
    await buttonByText(wrapper, '重试')!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.card')).toHaveLength(1)
  })

  it('筛选状态写进 URL，且页面按 URL 还原', async () => {
    const { wrapper, router } = await mountPage()
    await buttonByText(wrapper, '政策类')!.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.query.cat).toBe('industry_policy')
    expect(router.currentRoute.value.query.tab).toBe('policy')
  })

  it('带查询参数的 URL 直接打开就生效', async () => {
    // total 必须够大：否则第 2 页会被「页码越界」逻辑拉回第 1 页，测不到 offset
    vi.mocked(listArticles).mockResolvedValue(makePage([makeItem('a1')], 120))
    const router = makeRouter()
    await router.push('/category?cat=funding_subsidy&range=30d&sort=value_score_desc&page=2')
    await router.isReady()
    mount(CategoryView, { global: { plugins: [router] } })
    await flushPromises()

    const options = lastOptions()
    expect(options.category).toBe('funding_subsidy')
    expect(options.sort).toBe('value_score_desc')
    expect(options.offset).toBe(10)
    expect(options.publishedFrom).toBeTruthy()
  })

  it('旧版 relevance_desc / relevance_score_desc 链接归一化为价值分排序', async () => {
    for (const legacy of ['relevance_desc', 'relevance_score_desc']) {
      vi.mocked(listArticles).mockClear()
      const router = makeRouter()
      await router.push('/category?sort=' + legacy)
      await router.isReady()
      mount(CategoryView, { global: { plugins: [router] } })
      await flushPromises()

      expect(lastOptions().sort).toBe('value_score_desc')
    }
  })

  it('已下线的分类置信度排序退回发布时间，避免与卡片评分错位', async () => {
    const router = makeRouter()
    await router.push('/category?sort=confidence_desc')
    await router.isReady()
    mount(CategoryView, { global: { plugins: [router] } })
    await flushPromises()

    expect(lastOptions().sort).toBe('published_desc')
  })
})

describe('竞态守卫', () => {
  it('先发后到的旧响应不会覆盖新筛选的结果', async () => {
    const { wrapper } = await mountPage()

    const pending: ((page: ArticleListPage) => void)[] = []
    vi.mocked(listArticles).mockImplementation(
      () =>
        new Promise<ArticleListPage>((resolve) => {
          pending.push(resolve)
        }),
    )

    await buttonByText(wrapper, '政策类')!.trigger('click')
    await flushPromises()
    await buttonByText(wrapper, '项目申报类')!.trigger('click')
    await flushPromises()
    expect(pending).toHaveLength(2)

    // 后发的请求先回
    pending[1](makePage([makeItem('policy-proj', { title: '项目申报类结果' })]))
    await flushPromises()
    // 先发的请求后回，必须被丢弃
    pending[0](makePage([makeItem('policy-old', { title: '政策类旧结果' })]))
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('项目申报类结果')
    expect(text).not.toContain('政策类旧结果')
    expect(callUrls()).toHaveLength(3)
  })
})

describe('取消在途请求与筛选词表降级', () => {
  it('切换筛选会中止上一笔列表请求；卸载中止当前请求且迟到响应不写状态', async () => {
    const { wrapper, router } = await mountPage()
    const signals: Array<AbortSignal | undefined> = []
    const resolvers: Array<(page: ArticleListPage) => void> = []
    vi.mocked(listArticles).mockImplementation((options) => {
      signals.push(options?.signal)
      return new Promise<ArticleListPage>((resolve) => {
        resolvers.push(resolve)
      })
    })

    await buttonByText(wrapper, '政策类')!.trigger('click')
    await flushPromises()
    expect(signals).toHaveLength(1)
    expect(signals[0]).toBeInstanceOf(AbortSignal)
    expect(signals[0]?.aborted).toBe(false)

    await buttonByText(wrapper, '项目申报类')!.trigger('click')
    await flushPromises()
    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)

    resolvers[0](makePage([makeItem('old', { title: '旧筛选迟到结果' })]))
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧筛选迟到结果')

    resolvers[1](makePage([makeItem('new', { title: '新筛选结果' })]))
    await flushPromises()
    expect(wrapper.text()).toContain('新筛选结果')

    vi.mocked(listArticles).mockImplementation((options) => {
      signals.push(options?.signal)
      return new Promise<ArticleListPage>(() => {})
    })
    await router.push('/category?cat=funding_subsidy')
    await flushPromises()
    expect(signals).toHaveLength(3)
    expect(signals[2]?.aborted).toBe(false)
    wrapper.unmount()
    expect(signals[2]?.aborted).toBe(true)
  })

  it('来源与行业词表加载失败只显示局部提示，不阻塞列表展示', async () => {
    vi.mocked(listSources).mockRejectedValue(new Error('sources down'))
    vi.mocked(listIndustries).mockRejectedValue(new Error('industries down'))
    const { wrapper } = await mountPage()
    expect(wrapper.text()).toContain('发布单位加载失败：sources down')
    expect(wrapper.text()).toContain('行业领域加载失败：industries down')
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重试')).toBe(true)
    expect(wrapper.text()).toContain('标题 a1')
  })

  it('列表请求被取消的错误不显示为加载失败', async () => {
    const { HttpError } = await import('@/api/http')
    vi.mocked(listArticles).mockRejectedValueOnce(
      new HttpError(0, '请求已取消', { machineCode: 'canceled' }),
    )
    const { wrapper } = await mountPage()
    expect(wrapper.text()).not.toContain('请求已取消')
  })

  it('S-6：切到起止倒置的非法时间区间时，先中止上一笔在途请求且不发新请求', async () => {
    const { wrapper, router } = await mountPage()
    let capturedSignal: AbortSignal | undefined
    vi.mocked(listArticles).mockImplementation((options) => {
      capturedSignal = options?.signal
      return new Promise<ArticleListPage>(() => {})
    })
    await buttonByText(wrapper, '政策类')!.trigger('click')
    await flushPromises()
    expect(capturedSignal).toBeInstanceOf(AbortSignal)
    expect(capturedSignal?.aborted).toBe(false)
    const callsBefore = vi.mocked(listArticles).mock.calls.length

    await router.push('/category?range=custom&from=2026-11-10&to=2026-11-01')
    await flushPromises()
    expect(capturedSignal?.aborted).toBe(true)
    expect(vi.mocked(listArticles).mock.calls.length).toBe(callsBefore)
    expect(wrapper.text()).toContain('开始日期不能晚于结束日期')
  })
})

describe('WP9 分类浏览分页口径（R2）', () => {
  it('lower_bound + has_more 只额外加一页（不双加），越界页码被拒绝', async () => {
    const items = Array.from({ length: 10 }, (_, index) => makeItem('p' + index))
    vi.mocked(listArticles)
      .mockResolvedValueOnce({
        ...makePage(items, 20),
        totalScope: 'lower_bound',
        count: 10,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        ...makePage([makeItem('p3')], 30),
        totalScope: 'exact',
        count: 1,
        hasMore: false,
      })
    const { wrapper } = await mountPage()
    expect(wrapper.find('.status').text()).toContain('至少 20 条公告')
    expect(wrapper.find('.status').text()).not.toContain('共 20 条公告')
    // 基础 2 页 + has_more 1 页 = 3 页；若双加会错误显示 4 页
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 3 页')
    expect(wrapper.find('.pager__summary').text()).not.toContain('第 1 / 4 页')
    expect(wrapper.findAll('.el-pager li')).toHaveLength(3)
    // 越界页（超过基础 2 + 1）不会被 CategoryView.changePage 接受
    const appPager = wrapper.findComponent({ name: 'AppPager' })
    appPager.vm.$emit('update:page', 99)
    await flushPromises()
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)
    // 合法的额外页第 3 页可翻，offset=20
    await wrapper.findAll('.el-pager li')[2]!.trigger('click')
    await flushPromises()
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(listArticles).mock.calls[1]![0]?.offset).toBe(20)
    expect(wrapper.text()).toContain('标题 p3')
  })

  it('缺失 total_scope 时不宣称精确总数（State 行保守文案）', async () => {
    vi.mocked(listArticles).mockResolvedValueOnce(makePage([makeItem('a1')], 20))
    const { wrapper } = await mountPage()
    const status = wrapper.find('.status').text()
    expect(status).toContain('至少 20 条公告（总数未确认）')
    expect(status).not.toContain('共 20 条公告')
  })
})

describe('WP5 分类页统一状态、权限态与局部重试', () => {
  it('刷新失败保留旧数据并标 partial，可重试恢复', async () => {
    const { wrapper } = await mountPage()
    expect(wrapper.find('.category').attributes('data-state')).toBe('loaded')
    expect(wrapper.text()).toContain('标题 a1')
    vi.mocked(listArticles).mockRejectedValueOnce(new Error('刷新服务不可用'))
    await buttonByText(wrapper, '政策类')!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.category').attributes('data-state')).toBe('partial')
    expect(wrapper.text()).toContain('标题 a1')
    expect(wrapper.text()).toContain('刷新失败，显示上次结果：刷新服务不可用')
    vi.mocked(listArticles).mockResolvedValueOnce(makePage([makeItem('fresh')]))
    await wrapper.find('.block-stale__retry').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('标题 fresh')
    expect(wrapper.find('.category').attributes('data-state')).toBe('loaded')
  })

  it('401/403 映射权限态：401 提供重新登录入口，403 提示无权限', async () => {
    vi.mocked(listArticles).mockRejectedValueOnce(new HttpError(401, '未登录'))
    const first = await mountPage()
    expect(first.wrapper.find('.category').attributes('data-state')).toBe('forbidden')
    expect(first.wrapper.text()).toContain('登录状态已失效')
    expect(first.wrapper.text()).toContain('重新登录')

    vi.mocked(listArticles).mockRejectedValueOnce(new HttpError(403, '无权限'))
    const second = await mountPage()
    expect(second.wrapper.find('.category').attributes('data-state')).toBe('forbidden')
    expect(second.wrapper.text()).toContain('无权限查看分类公告')
    expect(second.wrapper.text()).toContain('联系管理员')
  })

  it('来源/行业词表失败可单块重试且不阻塞列表', async () => {
    vi.mocked(listSources)
      .mockRejectedValueOnce(new Error('sources down'))
      .mockResolvedValueOnce([
        { source: 'ctp_kjb', count: 3, avg_confidence: 0.8, latest_published_at: null },
      ])
    vi.mocked(listIndustries)
      .mockRejectedValueOnce(new Error('industries down'))
      .mockResolvedValueOnce([
        {
          id: 'next_gen_it',
          name: '新一代信息技术',
          description: '',
          keywords: [],
          article_count: 1,
        },
      ])
    const { wrapper } = await mountPage()
    expect(wrapper.text()).toContain('标题 a1')
    const errorRows = wrapper.findAll('.adv-row[data-state="error"]')
    expect(errorRows).toHaveLength(2)
    await errorRows[0]!.find('.adv-retry').trigger('click')
    await flushPromises()
    expect(vi.mocked(listSources)).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('长春高新区')
    await wrapper.findAll('.adv-row[data-state="error"]')[0]!.find('.adv-retry').trigger('click')
    await flushPromises()
    expect(vi.mocked(listIndustries)).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('新一代信息技术')
  })
})
