import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { SearchItem, SearchPayload } from '@/api/search'
import { HttpError } from '@/api/http'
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
async function settle(): Promise<void> {
  for (let index = 0; index < 3; index += 1) {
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
function fixturePayload(file: string): SearchPayload {
  const raw = JSON.parse(readFileSync(join(process.cwd(), 'tests', 'fixtures', file), 'utf8')) as {
    data: SearchPayload
  }
  return raw.data
}
function makeItem(id: string): SearchItem {
  return {
    article_id: id,
    source: 'ctp_kjb',
    url: 'https://example.com/' + id,
    title: '结果 ' + id,
    published_at: '2026-11-01 09:00:00',
    published_at_utc: '2026-11-01 01:00:00',
    content_length: 1200,
    category: 'project_application',
    category_confidence: 0.9,
    industry: 'next_gen_it',
    industry_confidence: 0.8,
    tags: [],
    relevance: {
      score: 0.9,
      tag_confidence: 0.9,
      title_hits: 1,
      body_hits: 2,
      matched_tags: [],
      matched_terms: ['申报'],
    },
    value_score: 0.9,
    value_band: 'high',
  }
}
function makePayload(items: SearchItem[], extra: Partial<SearchPayload> = {}): SearchPayload {
  return {
    query: '申报',
    matched_tags: [],
    terms: ['申报'],
    total: items.length,
    total_scope: 'exact',
    groups: [{ category: 'project_application', count: items.length, items }],
    sort: 'relevance',
    ...extra,
  }
}
beforeEach(() => {
  vi.clearAllMocks()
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
  vi.mocked(searchArticles).mockResolvedValue(makePayload([makeItem('a1')]))
})

describe('WP7 搜索契约：keyword / semantic / hybrid 截断与 total 下界', () => {
  it('keyword 截断：total 显示为下界、已加载条数单列、说明候选集打满，分页按已加载条数', async () => {
    vi.mocked(searchArticles).mockResolvedValue(
      fixturePayload('contract/search-keyword-truncated.json'),
    )
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 2000 条结果')
    expect(status).not.toContain('共找到 2000 条结果')
    expect(status).toContain('当前展示前 1 条')
    expect(status).toContain('候选集已打满 2000 条，结果可能不完整')
    expect(status).toContain('另有 3 篇无发布时间未计入')
    expect(wrapper.findAll('.results .card').length).toBe(1)
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 1 页')
  })

  it('semantic 截断：total 为下界并提示语义候选超限', async () => {
    vi.mocked(searchArticles).mockResolvedValue(
      fixturePayload('wp7/search-semantic-truncated.json'),
    )
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 240 条结果')
    expect(status).not.toContain('共找到 240 条结果')
    expect(status).toContain('当前展示前 2 条')
    expect(status).toContain('部分类别语义候选超过上限，结果可能不完整')
    expect(status).not.toContain('候选集已打满 2000 条')
    expect(wrapper.findAll('.results .card').length).toBe(2)
  })

  it('hybrid 截断：total 为下界、说明语义与关键词候选已达上限并保留无日期说明', async () => {
    vi.mocked(searchArticles).mockResolvedValue(fixturePayload('wp7/search-hybrid-truncated.json'))
    const { wrapper } = await mountAt('/search?q=2026年度项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 260 条结果')
    expect(status).toContain('当前展示前 2 条')
    expect(status).toContain('语义与关键词候选已达上限，结果可能不完整')
    expect(status).toContain('另有 1 篇无发布时间未计入')
  })

  it('语义不可用回退关键词：明示回退但不把未截断 total 写成下界', async () => {
    vi.mocked(searchArticles).mockResolvedValue(fixturePayload('wp7/search-semantic-fallback.json'))
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到 1 条结果')
    expect(status).not.toContain('至少')
    expect(status).toContain('语义检索不可用，已回退关键词检索')
    expect(status).not.toContain('结果可能不完整')
  })

  it('未截断的 semantic/hybrid：total 精确展示，不出现下界/截断文案', async () => {
    for (const mode of ['semantic', 'hybrid'] as const) {
      vi.mocked(searchArticles).mockResolvedValue(
        makePayload([makeItem('a1'), makeItem('a2')], {
          mode,
          total: 2,
          count: 2,
          truncated: false,
        }),
      )
      const { wrapper } = await mountAt('/search?q=项目申报')
      const status = wrapper.find('.status').text()
      expect(status).toContain('共找到 2 条结果')
      expect(status).not.toContain('至少')
      expect(status).not.toContain('结果可能不完整')
      wrapper.unmount()
    }
  })
})

describe('WP7 搜索交互回归：IME 组合提交、清空、返回、筛选、分页', () => {
  it('IME 组合期间 Enter 不提交检索；组合结束后提交一次', async () => {
    const { wrapper } = await mountAt('/search')
    const input = wrapper.find('#search-input')
    await input.setValue('项目申报')
    await input.trigger('compositionstart')
    const composingEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    })
    input.element.dispatchEvent(composingEnter)
    expect(composingEnter.defaultPrevented).toBe(true)
    const safariEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    })
    input.element.dispatchEvent(safariEnter)
    expect(safariEnter.defaultPrevented).toBe(true)
    await input.trigger('compositionend')
    await flushPromises()
    expect(searchArticles).not.toHaveBeenCalled()
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(searchArticles).toHaveBeenCalledTimes(1)
    expect(vi.mocked(searchArticles).mock.calls[0]?.[0]).toBe('项目申报')
    // 清空后回到引导态并发起浏览请求（无关键词）
    await wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '清除')!
      .trigger('click')
    await settle()
    expect(wrapper.find('.status').text()).toContain('输入关键词开始检索')
    expect((wrapper.find('#search-input').element as HTMLInputElement).value).toBe('')
  })

  it('过滤与分页沿用现有行为；浏览器返回恢复上一条关键词与结果', async () => {
    vi.mocked(searchArticles).mockImplementation(async (q: string) => {
      const items =
        q === '资金'
          ? [makeItem('fund-1'), makeItem('fund-2')]
          : [makeItem('proj-1'), makeItem('proj-2'), makeItem('proj-3')]
      return makePayload(items, {
        query: q,
        groups: [{ category: 'project_application', count: items.length, items }],
      })
    })
    const { wrapper, router } = await mountAt('/search?q=申报')
    expect(wrapper.findAll('.results .card').length).toBe(3)
    const input = wrapper.find('#search-input')
    await input.setValue('资金')
    await wrapper.find('form.searchbox').trigger('submit')
    await settle()
    expect(wrapper.findAll('.results .card').length).toBe(2)
    expect(router.currentRoute.value.query.q).toBe('资金')
    // 切到每页 10 条的默认分页仍按已加载结果分页
    router.back()
    await settle()
    expect(router.currentRoute.value.query.q).toBe('申报')
    expect(wrapper.findAll('.results .card').length).toBe(3)
    expect((wrapper.find('#search-input').element as HTMLInputElement).value).toBe('申报')
    // 分类筛选落到请求参数
    await wrapper
      .findAll('.filters button')
      .find((node) => node.text().trim() === '项目申报')!
      .trigger('click')
    await settle()
    const lastCall = vi.mocked(searchArticles).mock.calls.at(-1)
    expect(lastCall?.[0]).toBe('申报')
    expect(lastCall?.[1]?.categories).toEqual(['project_application'])
    expect(wrapper.find('.filters button[aria-pressed="true"]').text()).toContain('项目申报')
  })
})

describe('WP7 审查修复：Search 权限态（结构化 status）与 refreshing', () => {
  it('403 即使后端文案不同（需要服务级 API Key）也映射为 forbidden 并引导联系管理员', async () => {
    vi.mocked(searchArticles).mockRejectedValue(new HttpError(403, '需要服务级 API Key'))
    const { wrapper } = await mountAt('/search?q=项目申报')
    expect(wrapper.find('.search').attributes('data-state')).toBe('forbidden')
    expect(wrapper.text()).toContain('无权限执行检索')
    expect(wrapper.text()).toContain('当前账号无权访问检索，请联系管理员')
    expect(wrapper.text()).toContain('联系管理员')
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重试')).toBe(false)
  })

  it('401 映射为 forbidden 并提供重新登录按钮', async () => {
    vi.mocked(searchArticles).mockRejectedValue(new HttpError(401, 'unauthorized'))
    const { wrapper } = await mountAt('/search?q=项目申报')
    expect(wrapper.find('.search').attributes('data-state')).toBe('forbidden')
    expect(wrapper.text()).toContain('登录状态已失效')
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重新登录')).toBe(true)
  })

  it('同一查询上下文内改筛选：refreshing 保留旧结果，完成后替换为 loaded', async () => {
    vi.mocked(searchArticles).mockResolvedValueOnce(makePayload([makeItem('old')]))
    let resolveNext: (value: SearchPayload) => void = () => {}
    const { wrapper } = await mountAt('/search?q=申报')
    expect(wrapper.find('.search').attributes('data-state')).toBe('loaded')
    expect(wrapper.text()).toContain('结果 old')
    vi.mocked(searchArticles).mockImplementationOnce(
      () =>
        new Promise<SearchPayload>((resolve) => {
          resolveNext = resolve
        }),
    )
    await wrapper
      .findAll('.filters button')
      .find((node) => node.text().trim() === '项目申报')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.find('.search').attributes('data-state')).toBe('refreshing')
    expect(wrapper.text()).toContain('正在刷新结果')
    expect(wrapper.text()).toContain('结果 old')
    resolveNext(makePayload([makeItem('fresh')], { query: '申报' }))
    await settle()
    expect(wrapper.find('.search').attributes('data-state')).toBe('loaded')
    expect(wrapper.text()).toContain('结果 fresh')
    expect(wrapper.text()).not.toContain('结果 old')
  })
})
