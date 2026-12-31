import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { nextTick } from 'vue'
import type { ArticleDetail } from '@/api/article'
import type { ArticleListItem } from '@/api/articles'
import { useAuthStore } from '@/stores/auth'
import { HttpError } from '@/api/http'
const getArticle = vi.fn()
const getChecklist = vi.fn()
const generateChecklist = vi.fn()
const listArticles = vi.fn()
const listTags = vi.fn()
const addFavorite = vi.fn()
const removeFavorite = vi.fn()
vi.mock('@/api/account', () => ({
  addFavorite: (...args: unknown[]) => addFavorite(...args),
  removeFavorite: (...args: unknown[]) => removeFavorite(...args),
}))
vi.mock('@/api/article', () => ({
  getArticle: (...args: unknown[]) => getArticle(...args),
  getChecklist: (...args: unknown[]) => getChecklist(...args),
  generateChecklist: (...args: unknown[]) => generateChecklist(...args),
}))
vi.mock('@/api/articles', () => ({ listArticles: (...args: unknown[]) => listArticles(...args) }))
vi.mock('@/api/tags', () => ({
  listTags: (...args: unknown[]) => listTags(...args),
  tagName: (defs: { id: string; name: string }[], id: string) =>
    defs.find((item) => item.id === id)?.name ?? id,
}))
import ArticleView from '@/views/ArticleView.vue'
const Blank = { template: '<div />' }
function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/category', name: 'category', component: Blank },
      { path: '/search', name: 'search', component: Blank },
      { path: '/article/:id', name: 'article', component: ArticleView },
    ],
  })
}
function detail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    article_id: 'a1',
    source: 'ctp_kjb',
    url: 'https://example.com/a1',
    title: '关于组织申报2026年度科技型中小企业技术创新项目的通知',
    published_at: '2026-11-06T09:00:54+08:00',
    published_at_utc: '2026-11-06T01:00:54Z',
    content_length: 1200,
    body: '第一段正文。\n\n第二段正文。',
    category: 'project_application',
    category_confidence: 0.93,
    category_engine: 'llm',
    tag_engine: 'llm',
    extract_engine: 'llm',
    analyzed_at: '2026-11-06T10:00:00+00:00',
    tags: [{ tag: 'funding', confidence: 0.8, evidence: '补贴', engine: 'llm' }],
    extractions: {},
    relevance_score: 0.91,
    relevance_engine: 'llm',
    relevance_reason: '含申报截止时间与资助额度，信息具体可行动。',
    ...overrides,
  }
}
async function mountView(path = '/article/a1', attach = false) {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const pinia = createPinia()
  setActivePinia(pinia)
  const auth = useAuthStore()
  auth.applyUser({
    id: 1,
    username: 'admin',
    display_name: '管理员',
    department: '',
    role: 'admin',
    status: 'active',
    must_change_password: false,
    last_login_at: null,
    created_at: '',
    updated_at: '',
    is_admin: true,
  })
  const wrapper = mount(ArticleView, {
    global: { plugins: [router, pinia] },
    ...(attach ? { attachTo: document.body } : {}),
  })
  await flushPromises()
  return { wrapper, router }
}
beforeEach(() => {
  vi.clearAllMocks()
  listTags.mockResolvedValue([])
  getChecklist.mockResolvedValue(null)
  listArticles.mockResolvedValue({
    items: [] as ArticleListItem[],
    total: 0,
    limit: 6,
    offset: 0,
    sort: 'published_desc',
    undatedExcluded: 0,
  })
  getArticle.mockResolvedValue(detail())
  addFavorite.mockResolvedValue(undefined)
  removeFavorite.mockResolvedValue({ removed: true })
})

describe('WP7 ArticleView 收藏失败恢复与 removed 结果', () => {
  it('新增失败保持未收藏并可重试成功；取消返回 removed=false 不翻转状态，重试 removed=true 才生效', async () => {
    addFavorite.mockRejectedValueOnce(new Error('收藏服务暂时不可用'))
    const { wrapper } = await mountView()
    const favoriteButton = () => wrapper.find('.head__actions button.btn')
    expect(favoriteButton().attributes('aria-pressed')).toBe('false')
    await favoriteButton().trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('收藏服务暂时不可用')
    expect(favoriteButton().attributes('aria-pressed')).toBe('false')
    expect(favoriteButton().text()).toContain('收藏')
    expect(favoriteButton().text()).not.toContain('已收藏')
    await favoriteButton().trigger('click')
    await flushPromises()
    expect(favoriteButton().attributes('aria-pressed')).toBe('true')
    expect(favoriteButton().text()).toContain('已收藏')
    expect(wrapper.find('.card__error').exists()).toBe(false)
    // 取消收藏：HTTP 成功但 removed=false，不得翻转状态
    removeFavorite.mockResolvedValueOnce({ removed: false })
    await favoriteButton().trigger('click')
    await flushPromises()
    expect(favoriteButton().attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).toContain('取消收藏未生效')
    // 再次取消：removed=true 才恢复为未收藏
    removeFavorite.mockResolvedValueOnce({ removed: true })
    await favoriteButton().trigger('click')
    await flushPromises()
    expect(favoriteButton().attributes('aria-pressed')).toBe('false')
    expect(wrapper.find('.card__error').exists()).toBe(false)
  })
})

describe('WP7 ArticleView 长正文、目录高亮与窄屏结构', () => {
  it('长正文全部渲染，目录完整；点击目录设置当前高亮并更新 aria-current', async () => {
    const sections = Array.from(
      { length: 30 },
      (_, index) => `<h2>第 ${index + 1} 节 标题</h2><p>${'很长的正文内容。'.repeat(30)}</p>`,
    ).join('')
    getArticle.mockResolvedValue(detail({ body_html: sections, content_length: 20000 }))
    const { wrapper } = await mountView()
    const items = wrapper.findAll('.toc__item')
    expect(items.length).toBe(30)
    expect(wrapper.find('.body--rich').text()).toContain('第 30 节 标题')
    expect(items[0]!.classes()).toContain('toc__item--active')
    expect(items[0]!.attributes('aria-current')).toBe('location')
    await items[4]!.trigger('click')
    await nextTick()
    const active = wrapper.findAll('.toc__item--active')
    expect(active.length).toBe(1)
    expect(active[0]!.text()).toBe('第 5 节 标题')
    expect(active[0]!.attributes('aria-current')).toBe('location')
    expect(active[0]!.attributes('aria-label')).toBeUndefined()
  })

  it('空字段仍显示「未提取到」，结构化字段缺失不导致崩溃', async () => {
    getArticle.mockResolvedValue(detail({ extractions: { project_application: {} } }))
    const { wrapper } = await mountView()
    expect(wrapper.text()).toContain('关键信息')
    expect(wrapper.findAll('.field__empty').length).toBeGreaterThan(0)
    expect(wrapper.text()).toContain('未提取到')
  })
})

describe('WP7 ArticleView 按需清单与弹窗焦点', () => {
  it('非申报文章不请求清单；申报文章管理员可按需生成并打开弹窗，弹窗具备焦点陷阱/Esc 配置', async () => {
    getArticle.mockResolvedValue(detail({ category: 'industry_policy', extractions: {} }))
    const first = await mountView()
    expect(getChecklist).not.toHaveBeenCalled()
    expect(first.wrapper.text()).not.toContain('申报准备清单')
    first.wrapper.unmount()

    getArticle.mockResolvedValue(detail({ extractions: { project_application: {} } }))
    generateChecklist.mockResolvedValue({
      article_id: 'a1',
      title: 't',
      url: 'u',
      engine: 'llm',
      generated_at: '2026-12-31T00:00:00Z',
      items: [{ text: '准备材料', basis: 'excerpt', source_text: '原文', verified: true }],
    })
    const { wrapper } = await mountView('/article/a1', true)
    const generate = wrapper.findAll('button').find((node) => node.text().includes('生成申报清单'))
    expect(generate).toBeTruthy()
    ;(generate!.element as HTMLElement).focus()
    await generate!.trigger('click')
    await flushPromises()
    expect(generateChecklist).toHaveBeenCalledWith(
      'a1',
      false,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    const dialog = wrapper.findComponent({ name: 'ElDialog' })
    expect(dialog.exists()).toBe(true)
    expect(dialog.props('trapFocus')).toBe(true)
    expect(dialog.props('closeOnPressEscape')).toBe(true)
    // 生成成功后清单入口变为「弹窗查看」；关闭时焦点会归还到这个仍存在的入口（真实关闭路径由 E2E 验证）
    const nextTrigger = wrapper.findAll('button').find((node) => node.text().trim() === '弹窗查看')
    expect(nextTrigger).toBeTruthy()
    expect(nextTrigger!.classes()).toContain('checklist__trigger')
    wrapper.unmount()
  })
})

describe('WP7 审查修复：Article 七态模型与权限引导', () => {
  it('403/401 使用结构化权限态 forbidden：不显示普通重试，给出登录/联系管理员引导', async () => {
    getArticle.mockRejectedValueOnce(new HttpError(403, '需要管理员权限'))
    const first = await mountView()
    expect(first.wrapper.find('.article').attributes('data-state')).toBe('forbidden')
    expect(first.wrapper.text()).toContain('无权查看该公告')
    expect(first.wrapper.text()).toContain('联系管理员')
    expect(first.wrapper.findAll('button').some((node) => node.text().includes('重新加载'))).toBe(
      false,
    )
    first.wrapper.unmount()

    getArticle.mockRejectedValueOnce(new HttpError(401, 'unauthorized'))
    const second = await mountView()
    expect(second.wrapper.find('.article').attributes('data-state')).toBe('forbidden')
    expect(second.wrapper.findAll('button').some((node) => node.text().trim() === '重新登录')).toBe(
      true,
    )
    expect(second.wrapper.findAll('button').some((node) => node.text().includes('重新加载'))).toBe(
      false,
    )
  })

  it('refreshing：刷新详情时保留旧内容并标记 refreshing，完成后更新为 loaded', async () => {
    getArticle.mockResolvedValueOnce(detail({ title: '原始标题' }))
    let resolveRefresh: (value: ArticleDetail) => void = () => {}
    getArticle.mockImplementationOnce(
      () =>
        new Promise<ArticleDetail>((resolve) => {
          resolveRefresh = resolve
        }),
    )
    const { wrapper } = await mountView()
    expect(wrapper.find('.article').attributes('data-state')).toBe('loaded')
    const refresh = wrapper.findAll('button').find((node) => node.text().trim() === '刷新详情')
    expect(refresh).toBeTruthy()
    await refresh!.trigger('click')
    await flushPromises()
    expect(wrapper.find('.article').attributes('data-state')).toBe('refreshing')
    expect(wrapper.text()).toContain('正在刷新详情')
    expect(wrapper.find('.head__title').text()).toBe('原始标题')
    resolveRefresh(detail({ title: '刷新后的标题' }))
    await flushPromises()
    expect(wrapper.find('.article').attributes('data-state')).toBe('loaded')
    expect(wrapper.find('.head__title').text()).toBe('刷新后的标题')
  })

  it('partial：次要区块（标签/清单/同分类）失败时保留正文并标记 partial', async () => {
    listTags.mockRejectedValueOnce(new Error('tags down'))
    const { wrapper } = await mountView()
    await flushPromises()
    expect(wrapper.find('.article').attributes('data-state')).toBe('partial')
    expect(wrapper.text()).toContain('标签词表加载失败')
    expect(wrapper.find('.head__title').text()).toBe(
      '关于组织申报2026年度科技型中小企业技术创新项目的通知',
    )
  })

  it('empty：无标题/正文/标签/抽取的详情显示空态并标记 empty', async () => {
    getArticle.mockResolvedValue(
      detail({ title: '', body: '', body_html: '', tags: [], extractions: {}, category: null }),
    )
    const { wrapper } = await mountView()
    expect(wrapper.find('.article').attributes('data-state')).toBe('empty')
    expect(wrapper.text()).toContain('公告内容为空')
  })
})
