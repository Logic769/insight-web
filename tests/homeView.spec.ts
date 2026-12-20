/**
 * 首页数据接线测试：推荐与待办必须来自专用接口，不能用最新列表冒充。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { RouterLink, createMemoryHistory, createRouter, type Router } from 'vue-router'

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
        relevance_score: 0.92,
      },
      {
        ...article,
        article_id: 'rec2',
        title: '推荐公告二',
        relevance: 0.98,
        profile_reason: '内容质量综合评分',
        relevance_score: 0.71,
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
  it('推荐使用文章级 relevance_score，不再按分类置信度或画像综合分自算', async () => {
    const wrapper = await mountHome()
    expect(vi.mocked(listRecommendations)).toHaveBeenCalledWith(10)
    expect(wrapper.text()).toContain('按你的关注领域、收藏与浏览记录排序')
    const scores = wrapper.findAll('.rec__meta .score__value').map((node) => node.text())
    expect(scores).toEqual(['92', '71'])
  })

  it('本周高相关卡按文章级 relevance_score 统计近 7 天', async () => {
    vi.mocked(listArticles).mockResolvedValue({
      items: [
        { ...article, article_id: 'today-high', published_at: localDay(0) + ' 09:00:00' },
        {
          ...article,
          article_id: 'old-high',
          published_at: localDay(-10) + ' 09:00:00',
          relevance_score: 0.99,
        },
        {
          ...article,
          article_id: 'yesterday-low',
          published_at: localDay(-1) + ' 09:00:00',
          relevance_score: 0.5,
        },
      ],
      total: 3,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    const wrapper = await mountHome()
    const cards = wrapper.findAll('.cards__item')
    expect(cards[1].text()).toContain('近 7 天高相关度公告')
    expect(cards[1].find('.cards__value').text()).toContain('1')
    expect(cards[1].text()).toContain('文章相关度 ≥80 分（最新 100 篇、近 7 天）')
  })

  it('待办卡显示后端总数，明细只展示 Top5，链接指向项目申报分类', async () => {
    const wrapper = await mountHome()
    expect(vi.mocked(listTodos)).toHaveBeenCalledWith(5)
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
