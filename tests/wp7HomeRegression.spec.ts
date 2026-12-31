import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { ArticleListItem } from '@/api/articles'
import type { RecommendationItem } from '@/api/dashboard'
import type { TodoItem } from '@/api/dashboard'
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
function localDay(offset: number): string {
  const date = new Date()
  date.setDate(date.getDate() + offset)
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
const article: ArticleListItem = {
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
const rec: RecommendationItem = {
  ...article,
  article_id: 'rec1',
  title: '推荐公告一',
  relevance: 0.61,
  profile_reason: '匹配关注行业',
  relevance_score: 0.2,
  value_score: 0.92,
  value_band: 'high',
}
const todo: TodoItem = {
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
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
async function mountHome() {
  const router = makeRouter()
  await router.push('/')
  await router.isReady()
  const wrapper = mount(HomeView, { global: { plugins: [router] } })
  await flushPromises()
  return wrapper
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(listArticles).mockResolvedValue({
    items: [
      {
        ...article,
        article_id: 'today',
        published_at: localDay(0) + ' 09:00:00',
        value_score: 0.9,
        value_band: 'high',
      },
    ],
    total: 1,
    limit: 100,
    offset: 0,
    sort: 'published_desc',
    undatedExcluded: 0,
  })
  vi.mocked(categoryStats).mockResolvedValue([
    { category: 'project_application', count: 1, avg_confidence: 0.9 },
  ])
  vi.mocked(listCategories).mockResolvedValue([
    {
      id: 'project_application',
      name: '项目申报',
      description: '',
      keywords: [],
      tags: [],
      article_count: 1,
    },
  ])
  vi.mocked(listRecommendations).mockResolvedValue({ items: [rec], personalized: false })
  vi.mocked(listTodos).mockResolvedValue({ items: [todo], total: 1 })
})

describe('WP7 HomeView 区块独立加载与局部重试', () => {
  it('公告块慢时推荐/待办先可用且只显示局部骨架；公告到达后卡片生效', async () => {
    const gate = deferred<{
      items: ArticleListItem[]
      total: number
      limit: number
      offset: number
      sort: 'published_desc'
      undatedExcluded: number
    }>()
    vi.mocked(listArticles).mockReset()
    vi.mocked(listArticles).mockImplementationOnce(() => gate.promise as never)
    const wrapper = await mountHome()
    expect(wrapper.findAll('.cards__skeleton').length).toBe(2)
    expect(wrapper.text()).toContain('推荐公告一')
    expect(wrapper.text()).toContain('即将截止的申报')
    expect(wrapper.find('.cards').attributes('data-state')).toBe('initialLoading')
    expect(wrapper.find('.rec').attributes('data-state')).toBe('loaded')
    gate.resolve({
      items: [
        {
          ...article,
          article_id: 'today',
          published_at: localDay(0) + ' 09:00:00',
          value_score: 0.9,
          value_band: 'high',
        },
      ],
      total: 1,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    await flushPromises()
    expect(wrapper.findAll('.cards__skeleton').length).toBe(0)
    expect(wrapper.findAll('.cards__item')[0]!.text()).toContain('1')
    expect(wrapper.find('.cards').attributes('data-state')).toBe('loaded')
  })

  it('单块失败只重试该块，不重跑其它接口；恢复后错误汇总消失', async () => {
    vi.mocked(listRecommendations).mockRejectedValueOnce(new Error('推荐服务不可用'))
    const wrapper = await mountHome()
    expect(wrapper.text()).toContain('部分数据加载失败：推荐')
    expect(wrapper.find('.rec').text()).toContain('推荐内容加载失败')
    expect(wrapper.find('.rec').attributes('data-state')).toBe('error')
    vi.mocked(listArticles).mockClear()
    vi.mocked(listTodos).mockClear()
    vi.mocked(categoryStats).mockClear()
    vi.mocked(listCategories).mockClear()
    vi.mocked(listRecommendations).mockClear()
    const retry = wrapper.findAll('button').find((node) => node.text().includes('重试推荐'))
    expect(retry).toBeTruthy()
    await retry!.trigger('click')
    await flushPromises()
    expect(vi.mocked(listRecommendations)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(listArticles)).not.toHaveBeenCalled()
    expect(vi.mocked(listTodos)).not.toHaveBeenCalled()
    expect(vi.mocked(categoryStats)).not.toHaveBeenCalled()
    expect(vi.mocked(listCategories)).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('推荐公告一')
    expect(wrapper.text()).not.toContain('部分数据加载失败')
  })
})

describe('WP7 HomeView 刷新保留旧数据与提示', () => {
  it('自动刷新失败保留已加载数据并提示「更新失败，显示上次结果」；恢复后清除', async () => {
    vi.useFakeTimers()
    const wrapper = await mountHome()
    expect(wrapper.text()).toContain('推荐公告一')
    vi.mocked(listRecommendations).mockRejectedValueOnce(new Error('推荐刷新失败'))
    vi.mocked(listArticles).mockRejectedValueOnce(new Error('公告刷新失败'))
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    await flushPromises()
    expect(wrapper.text()).toContain('推荐公告一')
    expect(wrapper.findAll('.cards__item')[0]!.text()).toContain('1')
    expect(wrapper.text()).toContain('更新失败，显示上次结果')
    // 有旧数据时仅展示区块级 stale 提示，不再叠加顶部汇总告警
    expect(wrapper.find('.el-alert').exists()).toBe(false)
    expect(wrapper.find('.rec').attributes('data-state')).toBe('partial')
    expect(wrapper.find('.cards').attributes('data-state')).toBe('partial')
    expect(wrapper.text()).not.toContain('暂无推荐内容')
    await wrapper
      .findAll('button')
      .find((node) => node.text().includes('刷新数据'))!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('更新失败，显示上次结果')
    expect(wrapper.text()).not.toContain('部分数据加载失败')
    expect(wrapper.find('.rec').attributes('data-state')).toBe('loaded')
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('人工刷新中止在途自动刷新，旧慢响应迟到不覆盖新数据', async () => {
    vi.useFakeTimers()
    const wrapper = await mountHome()
    const slow = deferred<{
      items: ArticleListItem[]
      total: number
      limit: number
      offset: number
      sort: 'published_desc'
      undatedExcluded: number
    }>()
    let oldSignal: AbortSignal | undefined
    vi.mocked(listArticles).mockReset()
    vi.mocked(listArticles).mockImplementationOnce((options) => {
      oldSignal = options?.signal
      return slow.promise as never
    })
    vi.mocked(listRecommendations).mockRejectedValueOnce(new Error('慢刷新失败'))
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)
    expect(oldSignal?.aborted).toBe(false)
    vi.mocked(listArticles).mockResolvedValueOnce({
      items: [
        {
          ...article,
          article_id: 'fresh',
          title: '人工刷新结果',
          published_at: localDay(0) + ' 09:00:00',
        },
      ],
      total: 2,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    await wrapper
      .findAll('button')
      .find((node) => node.text().includes('刷新'))!
      .trigger('click')
    await flushPromises()
    expect(oldSignal?.aborted).toBe(true)
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('推荐公告一')
    // 旧慢响应迟到：不覆盖人工刷新的结果
    slow.resolve({
      items: [
        {
          ...article,
          article_id: 'stale',
          title: '过期结果',
          published_at: localDay(0) + ' 09:00:00',
        },
      ],
      total: 9,
      limit: 100,
      offset: 0,
      sort: 'published_desc',
      undatedExcluded: 0,
    })
    await flushPromises()
    expect(wrapper.text()).not.toContain('部分数据加载失败')
    expect(wrapper.find('.cards').attributes('data-state')).toBe('loaded')
    await vi.advanceTimersByTimeAsync(0)
    await flushPromises()
    expect(wrapper.find('.cards').attributes('data-state')).toBe('loaded')
    wrapper.unmount()
    vi.useRealTimers()
  })
})

describe('WP7 审查修复：公告块首次失败独立重试、权限态与七态模型', () => {
  it('公告块首次失败显示独立错误 UI，重试只重发公告请求', async () => {
    vi.mocked(listArticles).mockRejectedValueOnce(new Error('公告服务不可用'))
    const wrapper = await mountHome()
    expect(wrapper.text()).toContain('公告列表加载失败：公告服务不可用')
    expect(wrapper.text()).toContain('部分数据加载失败：公告列表')
    expect(wrapper.findAll('.cards__placeholder').length).toBe(2)
    expect(wrapper.find('.rec__item').exists()).toBe(true)
    vi.mocked(listArticles).mockClear()
    vi.mocked(listTodos).mockClear()
    vi.mocked(categoryStats).mockClear()
    vi.mocked(listCategories).mockClear()
    vi.mocked(listRecommendations).mockClear()
    const retry = wrapper.findAll('button').find((node) => node.text().trim() === '重试公告')
    expect(retry).toBeTruthy()
    await retry!.trigger('click')
    await flushPromises()
    expect(vi.mocked(listArticles)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(listTodos)).not.toHaveBeenCalled()
    expect(vi.mocked(categoryStats)).not.toHaveBeenCalled()
    expect(vi.mocked(listCategories)).not.toHaveBeenCalled()
    expect(vi.mocked(listRecommendations)).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('公告列表加载失败')
    expect(wrapper.text()).not.toContain('部分数据加载失败')
    expect(wrapper.find('.cards').attributes('data-state')).toBe('loaded')
  })

  it('公告块 403 映射为 forbidden 态并提示联系管理员，不提供无效重试', async () => {
    const { HttpError } = await import('@/api/http')
    vi.mocked(listArticles).mockRejectedValue(new HttpError(403, '需要管理员权限'))
    const wrapper = await mountHome()
    expect(wrapper.find('.home').attributes('data-state')).toBe('forbidden')
    expect(wrapper.find('.cards').attributes('data-state')).toBe('forbidden')
    expect(wrapper.text()).toContain('当前账号无权访问部分首页数据')
    expect(wrapper.text()).toContain('公告列表')
    expect(wrapper.text()).toContain('联系管理员')
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重试公告')).toBe(false)
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重新登录')).toBe(false)
    expect(wrapper.find('.rec').attributes('data-state')).toBe('loaded')
  })

  it('公告块 401 映射为 forbidden 态并提供重新登录按钮', async () => {
    const { HttpError } = await import('@/api/http')
    vi.mocked(listArticles).mockRejectedValue(new HttpError(401, 'unauthorized'))
    const wrapper = await mountHome()
    expect(wrapper.find('.home').attributes('data-state')).toBe('forbidden')
    expect(wrapper.text()).toContain('登录状态已失效，请重新登录')
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重新登录')).toBe(true)
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重试公告')).toBe(false)
  })
})
