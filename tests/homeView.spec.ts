/**
 * 首页数据接线测试：推荐与待办必须来自专用接口，不能用最新列表冒充。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { RouterLink, createMemoryHistory, createRouter, type Router } from 'vue-router'
import { HttpError } from '@/api/http'

vi.mock('@/api/articles', () => ({ listArticles: vi.fn() }))
vi.mock('@/api/category', () => ({ categoryStats: vi.fn(), listCategories: vi.fn() }))
vi.mock('@/api/dashboard', () => ({ listRecommendations: vi.fn(), listTodos: vi.fn() }))

const { listArticles } = await import('@/api/articles')
const { categoryStats, listCategories } = await import('@/api/category')
const { listRecommendations, listTodos } = await import('@/api/dashboard')
const HomeView = (await import('@/views/HomeView.vue')).default

const Blank = { template: '<div />' }

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/category', name: 'category', component: Blank },
      { path: '/search', name: 'search', component: Blank },
      { path: '/article/:id', name: 'article', component: Blank },
      { path: '/profile', name: 'profile', component: Blank },
    ],
  })
}

async function mountHome() {
  const router = makeRouter()
  await router.push('/')
  await router.isReady()
  const wrapper = mount(HomeView, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}

/** 本地时区的 YYYY-MM-DD，offset 为相对今天的天数 */
function localDay(offset: number): string {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

const article = {
  article_id: 'a1',
  source: 'ctp_kjb',
  url: 'https://example.com/a1',
  title: '最新公告',
  published_at: '2026-11-14 09:00:00',
  published_at_utc: '2026-11-14 01:00:00',
  content_length: 1000,
  category: 'project_application',
  category_confidence: 0.9,
  category_engine: 'llm',
  industry: 'next_gen_it',
  industry_confidence: 0.9,
  industry_engine: 'llm',
  tag_engine: 'llm',
  extract_engine: 'gne',
  analyzed_at: '2026-11-14 10:00:00',
  body: null,
  tags: [],
  relevance_score: 0.86,
  relevance_reason: '含申报截止时间与资助额度，信息具体可行动。',
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(listArticles).mockResolvedValue({
    items: [article],
    total: 480,
    limit: 100,
    offset: 0,
    sort: 'published_desc',
    undatedExcluded: 0,
  })
  vi.mocked(categoryStats).mockResolvedValue([
    { category: 'project_application', count: 101, avg_confidence: 0.9 },
  ])
  vi.mocked(listCategories).mockResolvedValue([
    {
      id: 'project_application',
      name: '项目申报',
      description: '',
      keywords: [],
      tags: [],
      article_count: 101,
    },
  ])
  vi.mocked(listRecommendations).mockResolvedValue({
    items: [
      {
        ...article,
        article_id: 'rec1',
        title: '推荐公告一',
        relevance: 0.61,
        profile_reason: '匹配关注行业',
        relevance_score: 0.2,
        value_score: 0.92,
        value_band: 'high',
      },
      {
        ...article,
        article_id: 'rec2',
        title: '推荐公告二',
        relevance: 0.98,
        profile_reason: '内容质量综合评分',
        relevance_score: 0.98,
        value_score: 0.71,
        value_band: 'medium',
      },
    ],
    personalized: true,
  })
  vi.mocked(listTodos).mockResolvedValue({
    items: [
      {
        article_id: 'todo1',
        title: '即将截止的申报',
        source: 'most_kjjh',
        url: 'https://example.com/todo1',
        published_at: '2026-11-10 09:00:00',
        category: 'project_application',
        category_confidence: 0.9,
        deadline: '2026-11-20',
        deadline_raw: '2026-11-20',
        days_left: 6,
      },
      {
        article_id: 'todo2',
        title: '三天内截止的申报',
        source: 'most_kjjh',
        url: 'https://example.com/todo2',
        published_at: '2026-11-10 09:00:00',
        category: 'project_application',
        category_confidence: 0.9,
        deadline: '2026-11-17',
        deadline_raw: '2026-11-17',
        days_left: 3,
      },
    ],
    total: 22,
  })
})

describe('HomeView 推荐与待办', () => {
  it('推荐优先使用 value_score 与 value_band，不再按分类置信度或画像综合分自算', async () => {
    const wrapper = await mountHome()
    expect(vi.mocked(listRecommendations)).toHaveBeenCalledWith(
      10,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(wrapper.text()).toContain('按你的关注领域、收藏与浏览记录排序')
    const scores = wrapper.findAll('.rec__meta .score__value').map((node) => node.text())
    expect(scores).toEqual(['92', '71'])
    const badges = wrapper.findAll('.rec__meta .score')
    expect(badges[0]!.classes()).toContain('score--high')
    expect(badges[1]!.classes()).toContain('score--medium')
    expect(badges[0]!.text()).toContain('价值')
  })

  it('本周高价值卡按服务端 value_band 统计近 7 天，缺失回退显示分 ≥80', async () => {
    vi.mocked(listArticles).mockResolvedValue({
      items: [
        {
          ...article,
          article_id: 'today-band-high',
          published_at: localDay(0) + ' 09:00:00',
          value_score: 0.3,
          value_band: 'high',
        },
        {
          ...article,
          article_id: 'today-fallback',
          published_at: localDay(0) + ' 09:00:00',
          relevance_score: 0.82,
        },
        {
          ...article,
          article_id: 'today-band-medium',
          published_at: localDay(0) + ' 09:00:00',
          value_score: 0.99,
          value_band: 'medium',
        },
        {
          ...article,
          article_id: 'old-high',
          published_at: localDay(-10) + ' 09:00:00',
          value_score: 0.99,
          value_band: 'high',
        },
      ],
      total: 4,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    const wrapper = await mountHome()
    const cards = wrapper.findAll('.cards__item')
    expect(cards[1].text()).toContain('近 7 天高价值公告')
    expect(cards[1].find('.cards__value').text()).toContain('2')
    expect(cards[1].text()).toContain('高价值公告（最新 100 篇、近 7 天）')
    expect(cards[1].text()).not.toContain('文章相关度')
  })

  it('待办卡显示后端总数，明细只展示 Top5，链接指向项目申报分类', async () => {
    const wrapper = await mountHome()
    expect(vi.mocked(listTodos)).toHaveBeenCalledWith(
      5,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    const cards = wrapper.findAll('.cards__item')
    expect(cards[2].text()).toContain('22')
    expect(wrapper.text()).toContain('近期申报截止')
    expect(wrapper.text()).toContain('即将截止的申报')
    expect(wrapper.text()).toContain('三天内截止的申报')
    const targets = wrapper.findAllComponents(RouterLink).map((node) => node.props('to'))
    expect(targets).toContainEqual({ name: 'category', query: { cat: 'project_application' } })
  })

  it('推荐接口失败时待办与概览仍展示，并提示部分加载失败', async () => {
    vi.mocked(listRecommendations).mockRejectedValue(new Error('推荐服务不可用'))
    const wrapper = await mountHome()
    expect(wrapper.text()).toContain('部分数据加载失败：推荐')
    expect(wrapper.text()).toContain('即将截止的申报')
    // 推荐失败不能显示成「暂无推荐内容」空态
    expect(wrapper.text()).toContain('推荐内容加载失败')
    expect(wrapper.text()).not.toContain('暂无推荐内容')
  })

  it('公告列表失败时概览卡显示占位而不是误导性的 0', async () => {
    vi.mocked(listArticles).mockRejectedValue(new Error('公告服务不可用'))
    const wrapper = await mountHome()
    const cards = wrapper.findAll('.cards__item')
    expect(cards[0].find('.cards__placeholder').exists()).toBe(true)
    expect(cards[1].find('.cards__placeholder').exists()).toBe(true)
    // 待办卡来自独立接口，仍显示真实数字
    expect(cards[2].text()).toContain('22')
  })

  it('匿名访问显示内容质量口径，并保留申报清单生成入口', async () => {
    vi.mocked(listRecommendations).mockResolvedValue({ items: [], personalized: false })
    const wrapper = await mountHome()
    expect(wrapper.text()).toContain('按内容质量与新鲜度排序')
    expect(wrapper.text()).toContain('申报清单生成')
  })
})

describe('HomeView：自动刷新、单飞与卸载中止', () => {
  async function mountHomeWithFakeTimers() {
    vi.useFakeTimers()
    const router = makeRouter()
    await router.push('/')
    await router.isReady()
    const wrapper = mount(HomeView, { global: { plugins: [router] } })
    await vi.advanceTimersByTimeAsync(0)
    await Promise.resolve()
    return wrapper
  }

  it('5 分钟自动刷新到点执行；卸载后清理定时器不再请求', async () => {
    const wrapper = await mountHomeWithFakeTimers()
    expect(listArticles).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(listArticles).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(listArticles).toHaveBeenCalledTimes(3)
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
    expect(listArticles).toHaveBeenCalledTimes(3)
    vi.useRealTimers()
  })

  it('单飞：上一次加载未完成时自动刷新不会重叠发请求；完成后恢复节奏', async () => {
    let resolveList: (value: unknown) => void = () => {}
    let capturedSignal: AbortSignal | undefined
    vi.mocked(listArticles).mockImplementationOnce((options) => {
      capturedSignal = options?.signal
      return new Promise((resolve) => {
        resolveList = resolve
      }) as never
    })
    vi.useFakeTimers()
    const router = makeRouter()
    await router.push('/')
    await router.isReady()
    const wrapper = mount(HomeView, { global: { plugins: [router] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(listArticles).toHaveBeenCalledTimes(1)
    expect(capturedSignal).toBeInstanceOf(AbortSignal)
    // 自动刷新时间到，但首屏请求仍在飞：不重叠
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(listArticles).toHaveBeenCalledTimes(1)
    resolveList({
      items: [article],
      total: 1,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(listArticles).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('卸载时中止全部在途分块请求，迟到响应不再写状态', async () => {
    let resolveList: (value: unknown) => void = () => {}
    let pageSignal: AbortSignal | undefined
    vi.mocked(listArticles).mockImplementationOnce((options) => {
      pageSignal = options?.signal
      return new Promise((resolve) => {
        resolveList = resolve
      }) as never
    })
    // 其余分块也保持在途，验证卸载会中止每一个区块自己的请求
    vi.mocked(categoryStats).mockImplementation(() => new Promise(() => {}) as never)
    vi.mocked(listCategories).mockImplementation(() => new Promise(() => {}) as never)
    vi.mocked(listRecommendations).mockImplementation(() => new Promise(() => {}) as never)
    vi.mocked(listTodos).mockImplementation(() => new Promise(() => {}) as never)
    const wrapper = await mountHome()
    expect(pageSignal).toBeInstanceOf(AbortSignal)
    expect(pageSignal?.aborted).toBe(false)
    const signals = [
      vi.mocked(categoryStats).mock.calls[0]?.[0]?.signal,
      vi.mocked(listCategories).mock.calls[0]?.[0]?.signal,
      vi.mocked(listRecommendations).mock.calls[0]?.[1]?.signal,
      vi.mocked(listTodos).mock.calls[0]?.[1]?.signal,
    ]
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true)
    wrapper.unmount()
    expect(pageSignal?.aborted).toBe(true)
    expect(signals.every((signal) => signal?.aborted === true)).toBe(true)
    resolveList({
      items: [article],
      total: 1,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('最新公告')
  })

  it('全部接口失败：显示错误提示、不刷新「数据更新于」、卡片显示占位', async () => {
    vi.mocked(listArticles).mockRejectedValue(new Error('a'))
    vi.mocked(categoryStats).mockRejectedValue(new Error('b'))
    vi.mocked(listCategories).mockRejectedValue(new Error('c'))
    vi.mocked(listRecommendations).mockRejectedValue(new Error('d'))
    vi.mocked(listTodos).mockRejectedValue(new Error('e'))
    const wrapper = await mountHome()
    expect(wrapper.text()).toContain('部分数据加载失败')
    expect(wrapper.text()).toContain('公告列表')
    expect(wrapper.text()).toContain('推荐')
    expect(wrapper.text()).toContain('待办')
    expect(wrapper.text()).toContain('分类分布')
    expect(wrapper.find('.home__refresh').exists()).toBe(false)
    expect(wrapper.find('.cards__placeholder').exists()).toBe(true)
  })

  it('待办卡失败但公告列表情成功时：待办显示占位，其余块正常', async () => {
    vi.mocked(listTodos).mockRejectedValue(new Error('todo down'))
    const wrapper = await mountHome()
    const cards = wrapper.findAll('.cards__item')
    expect(cards[0].text()).toContain('1')
    expect(cards[2].text()).toContain('—')
    expect(wrapper.text()).toContain('部分数据加载失败：待办')
  })
})

describe('HomeView 429 Retry-After 按服务端等待（不固定轮询/不强刷）', () => {
  it('429 带 Retry-After 时重排自动刷新，等待期内人工刷新不发请求，到点后恢复', async () => {
    vi.useFakeTimers()
    const router = makeRouter()
    await router.push('/')
    await router.isReady()
    const wrapper = mount(HomeView, { global: { plugins: [router] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)

    vi.mocked(listArticles).mockRejectedValueOnce(
      new HttpError(429, '太频繁', { retryAfterSeconds: 120, retryable: true }),
    )
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('更新失败，显示上次结果')

    // 等待期内不发自动刷新，人工点刷新也被服务端等待门槛挡住
    await vi.advanceTimersByTimeAsync(60 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    await wrapper
      .findAll('button')
      .find((node) => node.text().includes('刷新数据'))!
      .trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)

    // 再等 60s 到达 Retry-After 门槛后恢复自动刷新
    vi.mocked(listArticles).mockResolvedValue({
      items: [article],
      total: 1,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    await vi.advanceTimersByTimeAsync(60 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(3)
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('分类统计 500 与分类列表 429 同时失败时，仍按分类列表的 Retry-After 等待十分钟', async () => {
    vi.useFakeTimers()
    vi.mocked(categoryStats).mockRejectedValueOnce(new Error('统计 500'))
    vi.mocked(listCategories).mockRejectedValueOnce(
      new HttpError(429, '太频繁', { retryAfterSeconds: 600, retryable: true }),
    )
    const router = makeRouter()
    await router.push('/')
    await router.isReady()
    const wrapper = mount(HomeView, { global: { plugins: [router] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(categoryStats)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(listCategories)).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('统计 500')

    // 5 分钟时仍处在分类列表要求的 600 秒等待期内，不得提前自动刷新
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(categoryStats)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(listCategories)).toHaveBeenCalledTimes(1)

    // 到第 10 分钟门槛后恢复刷新
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(categoryStats)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(listCategories)).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('区块直接重试（重试公告）也遵守 Retry-After 等待门槛，到点后恢复', async () => {
    vi.useFakeTimers()
    const router = makeRouter()
    await router.push('/')
    await router.isReady()
    const wrapper = mount(HomeView, { global: { plugins: [router] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)

    vi.mocked(listArticles).mockRejectedValueOnce(
      new HttpError(429, '太频繁', { retryAfterSeconds: 120, retryable: true }),
    )
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    const retry = wrapper.findAll('button').find((node) => node.text().trim() === '重试公告')
    expect(retry).toBeTruthy()
    await retry!.trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(120 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(3)
    wrapper.unmount()
    vi.useRealTimers()
  })
})

describe('HomeView 静态审查修复：页面隐藏暂停自动刷新', () => {
  it('隐藏期间不后台刷新，回到前台立即补拉一次并重新计时', async () => {
    vi.useFakeTimers()
    const router = makeRouter()
    await router.push('/')
    await router.isReady()
    const wrapper = mount(HomeView, { global: { plugins: [router] } })
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
      expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)

      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
      expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
      expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(3)
    } finally {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      wrapper.unmount()
      vi.useRealTimers()
    }
  })
})
