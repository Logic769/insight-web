/** WP9 v2 搜索契约页面测试：消费 contract-v2 共享 fixture，验证截断/回退/索引更新与分页口径。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { SearchItem, SearchPayload } from '@/api/search'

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
const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'contract-v2')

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
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, file), 'utf8')) as {
    data: SearchPayload
  }
  return raw.data
}
function makeItem(id: string): SearchItem {
  return {
    article_id: id,
    source: 'demo_source_a',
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

describe('WP9 v2 搜索契约：keyword / semantic / hybrid', () => {
  it('keyword 精确分页：显示精确总数，不宣称语义状态', async () => {
    vi.mocked(searchArticles).mockResolvedValue(fixturePayload('search-keyword-exact.json'))
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到 1 条结果')
    expect(status).not.toContain('至少')
    expect(status).not.toContain('结果可能不完整')
    expect(status).not.toContain('语义')
    expect(wrapper.findAll('.results .card').length).toBe(1)
  })

  it('keyword 截断：total 为下界并提示候选集打满、无日期排除', async () => {
    vi.mocked(searchArticles).mockResolvedValue(fixturePayload('search-keyword-truncated.json'))
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 2000 条结果')
    expect(status).not.toContain('共找到 2000 条结果')
    expect(status).toContain('当前展示前 2 条')
    expect(status).toContain('候选集已打满 2000 条，结果可能不完整')
    expect(status).toContain('另有 3 篇无发布时间未计入')
    expect(status).not.toContain('语义索引更新中')
  })

  it('semantic 截断：显示语义候选上限，与关键词截断区分', async () => {
    vi.mocked(searchArticles).mockResolvedValue(fixturePayload('search-semantic-truncated.json'))
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 240 条结果')
    expect(status).not.toContain('共找到 240 条结果')
    expect(status).toContain('当前展示前 2 条')
    expect(status).toContain('部分类别语义候选超过上限，结果可能不完整')
    expect(status).not.toContain('候选集已打满 2000 条')
    expect(status).not.toContain('语义索引更新中')
  })

  it('semantic 回退：展示 user-safe 回退文案，不当作失败、不展示内部枚举', async () => {
    vi.mocked(searchArticles).mockResolvedValue(fixturePayload('search-semantic-fallback.json'))
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到 1 条结果')
    expect(status).not.toContain('至少')
    expect(status).toContain('本地语义模型不可用，已使用关键词检索')
    expect(status).not.toContain('local_model_unavailable')
    expect(status).not.toContain('结果可能不完整')
    expect(wrapper.findAll('.results .card').length).toBe(1)
  })

  it('semantic 索引更新中 + 关键词补集：显示更新提示，不把 total 写成下界', async () => {
    vi.mocked(searchArticles).mockResolvedValue(
      fixturePayload('search-semantic-updating-complement.json'),
    )
    const { wrapper } = await mountAt('/search?q=企业补贴申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到 2 条结果')
    expect(status).not.toContain('至少')
    expect(status).toContain('语义索引更新中')
    expect(wrapper.findAll('.results .card').length).toBe(2)
  })

  it('hybrid 关键词侧截断：只提示关键词候选上限，不冒充语义候选截断', async () => {
    vi.mocked(searchArticles).mockResolvedValue(fixturePayload('search-hybrid-truncated.json'))
    const { wrapper } = await mountAt('/search?q=2026年度项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 100 条结果')
    expect(status).toContain('当前展示前 2 条')
    expect(status).toContain('关键词候选已达上限，结果可能不完整')
    expect(status).not.toContain('语义与关键词候选已达上限')
    expect(status).not.toContain('部分类别语义候选超过上限')
    expect(status).toContain('另有 1 篇无发布时间未计入')
  })
})

describe('WP9 v2 分页口径兼容：candidate 别名/未知口径/缺失口径', () => {
  it('缺失 total_scope：不宣称精确总数，显示至少 N 条（总数未确认）', async () => {
    vi.mocked(searchArticles).mockResolvedValue(
      makePayload([makeItem('a1')], { total: 2, count: 1, total_scope: undefined }),
    )
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 2 条结果（总数未确认）')
    expect(status).not.toContain('共找到 2 条结果')
  })

  it('旧 total_scope=candidate 按 lower_bound 处理', async () => {
    vi.mocked(searchArticles).mockResolvedValue(
      makePayload([makeItem('a1')], { total: 3, count: 1, total_scope: 'candidate' }),
    )
    const { wrapper } = await mountAt('/search?q=项目申报')
    const status = wrapper.find('.status').text()
    expect(status).toContain('共找到至少 3 条结果')
    expect(status).not.toContain('共找到 3 条结果')
  })

  it('未知 total_scope 保守按 lower_bound；exact + has_more 不误判为下界', async () => {
    vi.mocked(searchArticles).mockResolvedValueOnce(
      makePayload([makeItem('a1')], { total: 2, count: 1, total_scope: 'weird_scope' }),
    )
    const first = await mountAt('/search?q=项目申报')
    expect(first.wrapper.find('.status').text()).toContain('共找到至少 2 条结果')
    first.wrapper.unmount()
    vi.mocked(searchArticles).mockResolvedValueOnce(
      makePayload([makeItem('a1')], {
        total: 2,
        count: 1,
        has_more: true,
        total_scope: 'exact',
        truncated: false,
      }),
    )
    const second = await mountAt('/search?q=项目申报')
    const status = second.wrapper.find('.status').text()
    expect(status).toContain('共找到 2 条结果')
    expect(status).not.toContain('至少')
  })
})
