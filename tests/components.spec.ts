/**
 * 单元测试：src/components 下的公共组件。
 * 覆盖规范 2.2.1（四）2 要求的 Props / Events 行为，以及导航的折叠与菜单交互。
 * 只断言用户可见行为，不碰内部实现细节。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { NotificationItem } from '@/api/notifications'
import { useAuthStore } from '@/stores/auth'
import { HttpError } from '@/api/http'

const notificationsApi = vi.hoisted(() => ({
  listNotifications: vi.fn(async () => ({ items: [] as NotificationItem[], total: 0, unread: 0 })),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(async () => 0),
}))

vi.mock('@/api/notifications', () => notificationsApi)

import App from '@/App.vue'
import AppNav from '@/components/AppNav.vue'
import AppPager from '@/components/AppPager.vue'
import ArticleCard from '@/components/ArticleCard.vue'
import EmptyState from '@/components/EmptyState.vue'
import ScoreBadge from '@/components/ScoreBadge.vue'
import SearchHighlight from '@/components/SearchHighlight.vue'
import SkeletonList from '@/components/SkeletonList.vue'

const Blank = { template: '<div />' }

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/category', name: 'category', component: Blank },
      { path: '/search', name: 'search', component: Blank },
      { path: '/profile', name: 'profile', component: Blank },
      { path: '/article/:id', name: 'article', component: Blank },
      { path: '/login', name: 'login', component: Blank },
      { path: '/403', name: 'forbidden', component: Blank, meta: { public: true } },
    ],
  })
}

async function mountWithRouter(
  component: unknown,
  props: Record<string, unknown> = {},
  initialPath = '/',
) {
  const router = makeRouter()
  await router.push(initialPath)
  await router.isReady()
  const pinia = createPinia()
  setActivePinia(pinia)
  const wrapper = mount(component as never, {
    props: props as never,
    global: { plugins: [router, pinia] },
  })
  return { wrapper, router }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  // AppNav 只在有登录会话时轮询通知；默认给已登录夹具，无登录场景在用例内显式清理
  localStorage.setItem('insight-web.auth.token', 'test-token')
  localStorage.setItem(
    'insight-web.auth.user',
    JSON.stringify({
      id: 1,
      username: 'tester',
      display_name: '测试用户',
      department: '',
      role: 'user',
      status: 'active',
      must_change_password: false,
      last_login_at: null,
      created_at: '',
      updated_at: '',
      is_admin: false,
    }),
  )
  notificationsApi.listNotifications.mockResolvedValue({ items: [], total: 0, unread: 0 })
  notificationsApi.markAllNotificationsRead.mockResolvedValue(0)
})

describe('ScoreBadge', () => {
  it('按 0-1 分数换算百分制并给出分级样式，默认文案为「价值」', () => {
    const high = mount(ScoreBadge, { props: { score: 0.92 } })
    expect(high.text()).toContain('价值')
    expect(high.text()).not.toContain('相关度')
    expect(high.text()).toContain('92')
    expect(high.classes()).toContain('score--high')

    const mid = mount(ScoreBadge, { props: { score: 0.65, label: '分类置信度' } })
    expect(mid.classes()).toContain('score--medium')
    expect(mid.text()).toContain('分类置信度')

    const low = mount(ScoreBadge, { props: { score: 0.31 } })
    expect(low.classes()).toContain('score--low')
  })

  it('传入 value_band 时配色与档位文案优先按服务端档位，而非分数阈值', () => {
    const bandedMid = mount(ScoreBadge, { props: { score: 0.95, band: 'medium' } })
    expect(bandedMid.classes()).toContain('score--medium')
    expect(bandedMid.text()).toContain('95')
    expect(bandedMid.attributes('title')).toContain('中')

    const bandedHigh = mount(ScoreBadge, { props: { score: 0.2, band: 'high' } })
    expect(bandedHigh.classes()).toContain('score--high')
    expect(bandedHigh.attributes('title')).toContain('高')
  })

  it('分数为空时不渲染', () => {
    const wrapper = mount(ScoreBadge, { props: { score: null } })
    expect(wrapper.find('.score').exists()).toBe(false)
  })

  it('withLabel=false 时只显示数值', () => {
    const wrapper = mount(ScoreBadge, { props: { score: 0.8, withLabel: false } })
    expect(wrapper.text()).toBe('80')
  })
})

describe('SearchHighlight', () => {
  it('把命中的关键词包进 mark', () => {
    const wrapper = mount(SearchHighlight, {
      props: { text: '关于项目申报的通知', terms: ['申报'] },
    })
    const marks = wrapper.findAll('mark')
    expect(marks).toHaveLength(1)
    expect(marks[0]!.text()).toBe('申报')
    expect(wrapper.text()).toBe('关于项目申报的通知')
  })

  it('多个词按最长优先，短词不会把长词切碎', () => {
    const wrapper = mount(SearchHighlight, {
      props: { text: '项目申报指南', terms: ['申报', '项目申报'] },
    })
    const marks = wrapper.findAll('mark').map((m) => m.text())
    expect(marks).toEqual(['项目申报'])
  })

  it('正则元字符按字面量处理，不会抛错', () => {
    const wrapper = mount(SearchHighlight, { props: { text: 'a.b(c)', terms: ['.', '('] } })
    expect(wrapper.findAll('mark').map((m) => m.text())).toEqual(['.', '('])
  })

  it('没有关键词时不产生 mark', () => {
    const wrapper = mount(SearchHighlight, { props: { text: '普通文本', terms: [] } })
    expect(wrapper.findAll('mark')).toHaveLength(0)
    expect(wrapper.text()).toBe('普通文本')
  })
})

describe('EmptyState', () => {
  it('默认文案与变体 class', () => {
    const wrapper = mount(EmptyState)
    expect(wrapper.text()).toContain('暂无数据')
    expect(wrapper.classes()).toContain('empty--no-data')
  })

  it('渲染标题、描述与操作插槽', () => {
    const wrapper = mount(EmptyState, {
      props: { title: '没有找到相关公告', description: '换个关键词试试', variant: 'no-result' },
      slots: { action: '<button class="retry">重试</button>' },
    })
    expect(wrapper.text()).toContain('没有找到相关公告')
    expect(wrapper.text()).toContain('换个关键词试试')
    expect(wrapper.classes()).toContain('empty--no-result')
    expect(wrapper.find('.retry').exists()).toBe(true)
  })
})

describe('SkeletonList', () => {
  it('按 rows 渲染占位条数', () => {
    const wrapper = mount(SkeletonList, { props: { rows: 3 } })
    expect(wrapper.findAll('.skeleton__item')).toHaveLength(3)
  })

  it('withBadge=false 时不渲染评分占位', () => {
    const wrapper = mount(SkeletonList, { props: { rows: 2, withBadge: false } })
    expect(wrapper.findAll('.skeleton__bar--badge')).toHaveLength(0)
  })
})

describe('AppPager', () => {
  it('总页数不超过 7 时全部列出，首尾按钮按边界禁用', () => {
    const wrapper = mount(AppPager, { props: { page: 1, totalPages: 3 } })
    expect(wrapper.findAll('.el-pager li')).toHaveLength(3)
    const buttons = wrapper.findAll('button')
    expect(buttons[0]!.attributes('disabled')).toBeDefined()
  })

  it('点击页码发出 update:page', async () => {
    const wrapper = mount(AppPager, { props: { page: 2, totalPages: 5 } })
    await wrapper.findAll('.el-pager li')[2]!.trigger('click')
    expect(wrapper.emitted('update:page')?.[0]).toEqual([3])
  })

  it('页数很多时显示首尾页与当前页附近页码', () => {
    const wrapper = mount(AppPager, { props: { page: 10, totalPages: 20 } })
    const numbers = wrapper
      .findAll('.el-pager li')
      .map((n) => n.text())
      .filter((text) => text !== '')
    expect(numbers).toEqual(['1', '9', '10', '11', '20'])
  })

  it('切换每页条数发出 update:pageSize', async () => {
    const wrapper = mount(AppPager, { props: { page: 1, totalPages: 5, pageSize: 10, total: 42 } })
    wrapper.findComponent({ name: 'ElPagination' }).vm.$emit('size-change', 20)
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('update:pageSize')?.[0]).toEqual([20])
    expect(wrapper.text()).toContain('42')
  })

  it('缺失 total_scope 不宣称精确共 N 条；lower_bound + has_more 允许额外一页', async () => {
    const missing = mount(AppPager, {
      props: { page: 1, totalPages: 3, pageSize: 10, total: 42 },
    })
    expect(missing.text()).toContain('至少 42 条（总数未确认）')
    expect(missing.text()).not.toContain('共 42 条')

    const lower = mount(AppPager, {
      props: {
        page: 1,
        totalPages: 2,
        pageSize: 10,
        total: 20,
        totalScope: 'lower_bound',
        hasMore: true,
      },
    })
    expect(lower.find('.pager__summary').text()).toContain('第 1 / 3 页')
    expect(lower.text()).toContain('至少 20 条')
    expect(lower.text()).not.toContain('共 20 条')
    expect(lower.findAll('.el-pager li')).toHaveLength(3)
    await lower.findAll('.el-pager li')[2]!.trigger('click')
    expect(lower.emitted('update:page')?.[0]).toEqual([3])
  })
})

describe('ArticleCard', () => {
  const base = {
    articleId: 'a1',
    title: '关于开展 2026 年度项目申报的通知',
    source: 'most_kjjh',
    publishedAt: '2026-11-10 09:30:00',
    category: 'project_application',
  }

  it('渲染分类、来源、日期与标题，并链接到详情', async () => {
    const { wrapper } = await mountWithRouter(ArticleCard, base)
    expect(wrapper.text()).toContain('科技部（国家科技管理信息系统）')
    expect(wrapper.text()).toContain('2026-11-10')
    expect(wrapper.text()).toContain('项目申报')
    expect(wrapper.find('a').exists()).toBe(true)
    await wrapper.find('a').trigger('click')
    expect(wrapper.emitted('click')?.[0]).toEqual(['a1'])
  })

  it('高价值才显示关键要素摘要', async () => {
    const high = await mountWithRouter(ArticleCard, {
      ...base,
      score: 0.9,
      highlights: ['截止 2026-11-30'],
      summary: '含申报截止时间与资助额度，信息具体可行动。',
    })
    expect(high.wrapper.text()).toContain('截止 2026-11-30')
    expect(high.wrapper.text()).toContain('要素摘要')
    expect(high.wrapper.text()).toContain('含申报截止时间与资助额度')

    const low = await mountWithRouter(ArticleCard, {
      ...base,
      score: 0.5,
      highlights: ['截止 2026-11-30'],
      summary: '含申报截止时间与资助额度，信息具体可行动。',
    })
    expect(low.wrapper.text()).not.toContain('截止 2026-11-30')
    expect(low.wrapper.text()).not.toContain('要素摘要')
  })

  it('高价值判断优先 value_band，缺失时回退显示分 ≥80', async () => {
    const bandHigh = await mountWithRouter(ArticleCard, {
      ...base,
      score: 0.3,
      valueBand: 'high',
      highlights: ['截止 2026-11-30'],
      summary: '高价值档位公告的摘要。',
    })
    expect(bandHigh.wrapper.text()).toContain('要素摘要')
    expect(bandHigh.wrapper.text()).toContain('截止 2026-11-30')
    expect(bandHigh.wrapper.text()).toContain('价值')

    const bandMedium = await mountWithRouter(ArticleCard, {
      ...base,
      score: 0.95,
      valueBand: 'medium',
      highlights: ['截止 2026-11-30'],
      summary: '中档位公告的摘要。',
    })
    expect(bandMedium.wrapper.text()).not.toContain('要素摘要')
    expect(bandMedium.wrapper.text()).not.toContain('截止 2026-11-30')
  })
})

describe('App shell 无障碍', () => {
  it('skip-link 指向 main-content，且目标可通过 tabindex 聚焦', async () => {
    const { wrapper } = await mountWithRouter(App)
    await flushPromises()
    const link = wrapper.find('.skip-link')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe('#main-content')
    const main = wrapper.find('main#main-content')
    expect(main.exists()).toBe(true)
    expect(main.attributes('tabindex')).toBe('-1')
    document.body.appendChild(wrapper.element)
    ;(main.element as HTMLElement).focus()
    expect(document.activeElement).toBe(main.element)
    wrapper.unmount()
  })

  it('未登录访问公开 /403：不挂载 AppNav、不请求通知、不跳登录页', async () => {
    localStorage.clear()
    const { wrapper, router } = await mountWithRouter(App, {}, '/403')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('forbidden')
    expect(wrapper.find('.shell').exists()).toBe(false)
    expect(wrapper.find('.side').exists()).toBe(false)
    expect(wrapper.find('main#main-content').exists()).toBe(true)
    expect(notificationsApi.listNotifications).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('AppNav', () => {
  it('渲染四个导航入口，并在折叠时切换 class', async () => {
    const { wrapper } = await mountWithRouter(AppNav)
    expect(wrapper.findAll('.side__link')).toHaveLength(4)
    expect(wrapper.find('.shell').classes()).not.toContain('shell--collapsed')
    await wrapper.find('.side__toggle').trigger('click')
    expect(wrapper.find('.shell').classes()).toContain('shell--collapsed')
  })

  it('无 token 时 AppNav 不启动通知轮询，点击铃铛也不发请求', async () => {
    localStorage.clear()
    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    expect(notificationsApi.listNotifications).not.toHaveBeenCalled()
    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    expect(notificationsApi.listNotifications).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('用户菜单触发按钮与通知面板具备 ARIA 关联，不再用 role=menu 伪装 span', async () => {
    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    const bell = wrapper.find('.nav__bell-btn')
    expect(bell.attributes('aria-haspopup')).toBe('dialog')
    expect(bell.attributes('aria-controls')).toBe('nav-bell-panel')
    await bell.trigger('click')
    await flushPromises()
    const panel = wrapper.find('#nav-bell-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.attributes('role')).toBe('dialog')

    const avatar = wrapper.find('.nav__avatar-btn')
    expect(avatar.element.tagName).toBe('BUTTON')
    expect(avatar.attributes('role')).not.toBe('menu')
    expect(avatar.attributes('aria-haspopup')).toBe('menu')
    expect(avatar.attributes('aria-expanded')).toBe('false')
    await avatar.trigger('click')
    await flushPromises()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await flushPromises()
    expect(wrapper.find('.nav__menu-item').exists()).toBe(true)
    const controls = avatar.attributes('aria-controls')
    expect(controls).toBeTruthy()
    expect(wrapper.find(`#${controls}`).exists()).toBe(true)
    wrapper.unmount()
  })

  it('侧边导航是 nav landmark，链接可用 Tab 聚焦', async () => {
    const { wrapper } = await mountWithRouter(AppNav)
    const nav = wrapper.find('nav.side')
    expect(nav.exists()).toBe(true)
    expect(nav.attributes('aria-label')).toBe('侧边导航')
    expect(nav.element.querySelectorAll('ul.side__menu > li > a.side__link').length).toBe(4)
    const links = wrapper.findAll('.side__link')
    expect(links).toHaveLength(4)
    for (const link of links) {
      expect(link.element.tagName).toBe('A')
      expect((link.element as HTMLElement).tabIndex).toBe(0)
      expect(link.attributes('role')).toBeUndefined()
    }
  })

  it('用户菜单可展开，退出登录跳转登录页', async () => {
    // 本用例只验证菜单命令与跳转，避免触发真实 logout 网络请求
    localStorage.removeItem('insight-web.auth.token')
    const { wrapper, router } = await mountWithRouter(AppNav)
    await wrapper.find('.nav__avatar-btn').trigger('click')
    const items = wrapper.findAll('.nav__menu-item')
    expect(items).toHaveLength(2)
    await items[1]!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('全局搜索把关键词带到检索页', async () => {
    const { wrapper, router } = await mountWithRouter(AppNav)
    const input = wrapper.find('.nav__search input')
    await input.setValue(' 资金补贴 ')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('search')
    expect(router.currentRoute.value.query.q).toBe('资金补贴')
  })

  it('输入法确认 Enter 不提交全局搜索，普通 Enter 才跳转', async () => {
    const { wrapper, router } = await mountWithRouter(AppNav)
    const input = wrapper.find('.nav__search input')
    expect(input.attributes('aria-label')).toBe('全局搜索公告关键词')
    await input.setValue('资金补贴')

    input.element.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('home')
    expect((input.element as HTMLInputElement).value).toBe('资金补贴')

    await input.trigger('keydown.enter')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('search')
    expect(router.currentRoute.value.query.q).toBe('资金补贴')
  })

  it('当前路由只按路径段匹配，/searchfoo 不会点亮检索入口', async () => {
    const { wrapper, router } = await mountWithRouter(AppNav)
    await router.push('/searchfoo')
    await router.isReady()
    expect(wrapper.findAll('.side__link--active')).toHaveLength(0)
    expect(wrapper.findAll('[aria-current="page"]')).toHaveLength(0)
  })

  it('有效检索页只点亮检索入口并标记 aria-current', async () => {
    const { wrapper, router } = await mountWithRouter(AppNav)
    await router.push('/search')
    await router.isReady()
    const active = wrapper
      .findAll('.side__link')
      .filter((l) => l.classes().includes('side__link--active'))
    expect(active).toHaveLength(1)
    expect(active[0]!.attributes('aria-label')).toBe('信息检索')
    expect(active[0]!.attributes('aria-current')).toBe('page')
  })

  it('铃铛显示未读数，点击通知标记已读并跳到详情', async () => {
    const item: NotificationItem = {
      id: 7,
      article_id: 'art-1',
      kind: 'project_application',
      title: '新增项目申报公告',
      message: '关于组织申报 2026 年度重点研发计划的通知',
      created_at: '2026-11-14T03:00:00Z',
      read_at: null,
      read: false,
      url: 'https://example.com/a.html',
      source: 'ctp_kjb',
      category: 'project_application',
      published_at: '2026-11-14 10:00:00',
    }
    notificationsApi.listNotifications.mockResolvedValue({
      items: [item],
      total: 1,
      unread: 1,
    })
    notificationsApi.markNotificationRead.mockResolvedValue({ ...item, read: true })

    const { wrapper, router } = await mountWithRouter(AppNav)
    await flushPromises()
    expect(wrapper.find('.nav__badge').text()).toBe('1')

    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.nav__bell-panel').text()).toContain('关于组织申报')
    await wrapper.find('.nav__bell-item').trigger('click')
    await flushPromises()
    expect(notificationsApi.markNotificationRead).toHaveBeenCalledWith(7)
    expect(router.currentRoute.value.name).toBe('article')
    expect(router.currentRoute.value.params.id).toBe('art-1')
  })

  it('全部已读清空角标', async () => {
    const base: NotificationItem = {
      id: 1,
      article_id: 'a1',
      kind: 'project_application',
      title: '新增项目申报公告',
      message: '通知一',
      created_at: '2026-11-14T03:00:00Z',
      read_at: null,
      read: false,
      url: null,
      source: null,
      category: null,
      published_at: null,
    }
    notificationsApi.listNotifications.mockResolvedValue({
      items: [base, { ...base, id: 2, article_id: 'a2', message: '通知二' }],
      total: 2,
      unread: 2,
    })
    notificationsApi.markAllNotificationsRead.mockResolvedValue(2)

    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    expect(wrapper.find('.nav__badge').text()).toBe('2')
    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.nav__bell-readall').trigger('click')
    await flushPromises()
    expect(notificationsApi.markAllNotificationsRead).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
  })

  it('迟到的轮询响应不会把「全部已读」的角标冲回来', async () => {
    const base: NotificationItem = {
      id: 1,
      article_id: 'a1',
      kind: 'project_application',
      title: '新增项目申报公告',
      message: '通知一',
      created_at: '2026-11-14T03:00:00Z',
      read_at: null,
      read: false,
      url: null,
      source: null,
      category: null,
      published_at: null,
    }
    let resolvePoll!: (value: { items: NotificationItem[]; total: number; unread: number }) => void
    notificationsApi.listNotifications
      .mockResolvedValueOnce({
        items: [base, { ...base, id: 2, article_id: 'a2' }],
        total: 2,
        unread: 2,
      })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePoll = resolve
        }),
      )
    notificationsApi.markAllNotificationsRead.mockResolvedValue(2)

    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    expect(wrapper.find('.nav__badge').text()).toBe('2')

    await wrapper.find('.nav__bell-btn').trigger('click')
    await Promise.resolve()
    await wrapper.find('.nav__bell-readall').trigger('click')
    await flushPromises()
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('加载中…')

    resolvePoll({ items: [base, { ...base, id: 2, article_id: 'a2' }], total: 2, unread: 2 })
    await flushPromises()
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('加载中…')
  })

  it('通知面板支持 Esc 与点击外部关闭，按钮带 aria-expanded', async () => {
    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    const button = wrapper.find('.nav__bell-btn')
    expect(button.attributes('aria-haspopup')).toBe('dialog')
    expect(button.attributes('aria-expanded')).toBe('false')

    await button.trigger('click')
    await flushPromises()
    expect(wrapper.find('.nav__bell-panel').exists()).toBe(true)
    expect(button.attributes('aria-expanded')).toBe('true')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.nav__bell-panel').exists()).toBe(false)

    await button.trigger('click')
    await flushPromises()
    expect(wrapper.find('.nav__bell-panel').exists()).toBe(true)
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await flushPromises()
    expect(wrapper.find('.nav__bell-panel').exists()).toBe(false)
  })

  it('点击未读通知等待服务端确认后才更新已读并跳转', async () => {
    const item: NotificationItem = {
      id: 9,
      article_id: 'art-9',
      kind: 'project_application',
      title: '新增项目申报公告',
      message: '关于组织申报的通知',
      created_at: '2026-11-14T03:00:00Z',
      read_at: null,
      read: false,
      url: null,
      source: null,
      category: null,
      published_at: null,
    }
    notificationsApi.listNotifications.mockResolvedValue({ items: [item], total: 1, unread: 1 })
    let resolveRead!: (value: NotificationItem) => void
    notificationsApi.markNotificationRead.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve
      }),
    )

    const { wrapper, router } = await mountWithRouter(AppNav)
    await flushPromises()
    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.nav__bell-item').trigger('click')
    await flushPromises()
    // 服务端确认前不跳转、不改已读态
    expect(router.currentRoute.value.name).not.toBe('article')
    expect(notificationsApi.markNotificationRead).toHaveBeenCalledWith(9)
    expect(wrapper.find('.nav__badge').text()).toBe('1')
    expect(wrapper.find('.nav__bell-item').classes()).toContain('nav__bell-item--unread')
    resolveRead({ ...item, read: true })
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('article')
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
  })

  it('等待已读确认期间用户切页：确认后不跳回旧通知，但仍更新本地已读态', async () => {
    const item: NotificationItem = {
      id: 10,
      article_id: 'art-10',
      kind: 'project_application',
      title: '新增项目申报公告',
      message: '关于组织申报的通知',
      created_at: '2026-11-14T03:00:00Z',
      read_at: null,
      read: false,
      url: null,
      source: null,
      category: null,
      published_at: null,
    }
    notificationsApi.listNotifications.mockResolvedValue({ items: [item], total: 1, unread: 1 })
    let resolveRead!: (value: NotificationItem) => void
    notificationsApi.markNotificationRead.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve
      }),
    )
    const { wrapper, router } = await mountWithRouter(AppNav)
    await flushPromises()
    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.nav__bell-item').trigger('click')
    await flushPromises()
    // 用户在已读请求返回前从侧栏切去个人中心
    await router.push('/profile')
    await flushPromises()
    resolveRead({ ...item, read: true })
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('profile')
    expect(router.currentRoute.value.params.id).toBeUndefined()
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
  })

  it('等待已读确认期间切换会话：旧会话确认后不跳转也不污染新会话状态', async () => {
    localStorage.setItem(
      'insight-web.auth.user',
      JSON.stringify({
        id: 1,
        username: 'alice',
        display_name: 'Alice',
        department: '',
        role: 'user',
        status: 'active',
        must_change_password: false,
        last_login_at: null,
        created_at: '',
        updated_at: '',
        is_admin: false,
      }),
    )
    localStorage.setItem('insight-web.auth.token', 'token-a')
    const item: NotificationItem = {
      id: 11,
      article_id: 'art-11',
      kind: 'project_application',
      title: '新增项目申报公告',
      message: '旧会话通知',
      created_at: '2026-11-14T03:00:00Z',
      read_at: null,
      read: false,
      url: null,
      source: null,
      category: null,
      published_at: null,
    }
    notificationsApi.listNotifications.mockResolvedValue({ items: [item], total: 1, unread: 1 })
    let resolveRead!: (value: NotificationItem) => void
    notificationsApi.markNotificationRead.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve
      }),
    )
    const { wrapper, router } = await mountWithRouter(AppNav)
    await flushPromises()
    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.nav__bell-item').trigger('click')
    await flushPromises()
    useAuthStore().clearSession()
    await flushPromises()
    resolveRead({ ...item, read: true })
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('home')
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
  })

  it('登出或切换账号后清空上一位用户的未读角标', async () => {
    const base: NotificationItem = {
      id: 1,
      article_id: 'a1',
      kind: 'project_application',
      title: '新增项目申报公告',
      message: '通知一',
      created_at: '2026-11-14T10:00:00Z',
      read_at: null,
      read: false,
      url: null,
      source: null,
      category: null,
      published_at: '2026-11-14 09:00:00',
    }
    notificationsApi.listNotifications.mockResolvedValue({ items: [base], total: 1, unread: 1 })
    localStorage.setItem(
      'insight-web.auth.user',
      JSON.stringify({
        id: 1,
        username: 'alice',
        display_name: 'Alice',
        department: '',
        role: 'user',
        status: 'active',
        must_change_password: false,
        last_login_at: null,
        created_at: '',
        updated_at: '',
        is_admin: false,
      }),
    )

    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    expect(wrapper.find('.nav__badge').text()).toBe('1')

    const auth = useAuthStore()
    auth.clearSession()
    await flushPromises()
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
    expect(wrapper.find('.nav__bell-panel').exists()).toBe(false)
  })
})

describe('AppNav 通知轮询生命周期与弱网', () => {
  const baseItem: NotificationItem = {
    id: 1,
    article_id: 'a1',
    kind: 'project_application',
    title: '新增项目申报公告',
    message: '通知一',
    created_at: '2026-11-14T10:00:00Z',
    read_at: null,
    read: false,
    url: null,
    source: null,
    category: null,
    published_at: '2026-11-14 09:00:00',
  }

  it('卸载时中止在途通知请求，迟到响应不写入状态', async () => {
    let resolvePending: (value: {
      items: NotificationItem[]
      total: number
      unread: number
    }) => void = () => {}
    let capturedSignal: AbortSignal | undefined
    notificationsApi.listNotifications.mockImplementationOnce(
      (_limit?: number, options?: { signal?: AbortSignal }) => {
        capturedSignal = options?.signal
        return new Promise((resolve) => {
          resolvePending = resolve
        })
      },
    )
    const { wrapper } = await mountWithRouter(AppNav)
    expect(capturedSignal).toBeInstanceOf(AbortSignal)
    expect(capturedSignal?.aborted).toBe(false)
    wrapper.unmount()
    expect(capturedSignal?.aborted).toBe(true)
    resolvePending({ items: [baseItem], total: 1, unread: 1 })
    await flushPromises()
  })

  it('通知拉取失败保留上一次成功的数据，不打扰用户', async () => {
    notificationsApi.listNotifications.mockResolvedValueOnce({
      items: [baseItem],
      total: 1,
      unread: 1,
    })
    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    expect(wrapper.find('.nav__badge').text()).toBe('1')
    notificationsApi.listNotifications.mockRejectedValueOnce(new Error('后端暂时不可用'))
    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.nav__badge').text()).toBe('1')
    expect(wrapper.find('.nav__bell-panel').text()).toContain('通知一')
  })

  it('页面隐藏时中止在途请求并跳过轮询；恢复可见立即刷新', async () => {
    let resolvePending: (value: {
      items: NotificationItem[]
      total: number
      unread: number
    }) => void = () => {}
    let capturedSignal: AbortSignal | undefined
    const { wrapper } = await mountWithRouter(AppNav)
    await flushPromises()
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
    notificationsApi.listNotifications.mockImplementationOnce(
      (_limit?: number, options?: { signal?: AbortSignal }) => {
        capturedSignal = options?.signal
        return new Promise((resolve) => {
          resolvePending = resolve
        })
      },
    )
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    // 隐藏后点击铃铛：请求在途，随后再次隐藏会取消它
    await wrapper.find('.nav__bell-btn').trigger('click')
    expect(capturedSignal).toBeInstanceOf(AbortSignal)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(capturedSignal?.aborted).toBe(true)
    resolvePending({ items: [], total: 0, unread: 0 })
    await flushPromises()
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(notificationsApi.listNotifications.mock.calls.length).toBeGreaterThanOrEqual(3)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    wrapper.unmount()
  })

  it('切换账号中止旧账号在途通知请求并清空角标', async () => {
    localStorage.setItem(
      'insight-web.auth.user',
      JSON.stringify({
        id: 1,
        username: 'alice',
        display_name: 'Alice',
        department: '',
        role: 'user',
        status: 'active',
        must_change_password: false,
        last_login_at: null,
        created_at: '',
        updated_at: '',
        is_admin: false,
      }),
    )
    let resolvePending: (value: {
      items: NotificationItem[]
      total: number
      unread: number
    }) => void = () => {}
    let capturedSignal: AbortSignal | undefined
    notificationsApi.listNotifications.mockImplementationOnce(
      (_limit?: number, options?: { signal?: AbortSignal }) => {
        capturedSignal = options?.signal
        return new Promise((resolve) => {
          resolvePending = resolve
        })
      },
    )
    const { wrapper } = await mountWithRouter(AppNav)
    const auth = useAuthStore()
    auth.clearSession()
    await flushPromises()
    expect(capturedSignal?.aborted).toBe(true)
    resolvePending({ items: [baseItem], total: 1, unread: 1 })
    await flushPromises()
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
  })
})

describe('AppNav WP5：服务端确认失败可重试与 Retry-After 轮询', () => {
  const unread: NotificationItem = {
    id: 3,
    article_id: 'art-3',
    kind: 'project_application',
    title: '待读通知',
    message: '通知内容',
    created_at: '2026-12-31T10:00:00Z',
    read_at: null,
    read: false,
    url: null,
    source: null,
    category: null,
    published_at: null,
  }

  it('标记已读失败时保留未读与角标，显示错误并可再次点击重试', async () => {
    notificationsApi.listNotifications.mockResolvedValue({ items: [unread], total: 1, unread: 1 })
    notificationsApi.markNotificationRead
      .mockRejectedValueOnce(new Error('标记已读暂不可用'))
      .mockResolvedValueOnce({ ...unread, read: true, read_at: '2026-12-31T10:01:00Z' })
    const { wrapper, router } = await mountWithRouter(AppNav)
    await flushPromises()
    await wrapper.find('.nav__bell-btn').trigger('click')
    await flushPromises()
    await wrapper.find('.nav__bell-item').trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('home')
    expect(wrapper.find('.nav__badge').text()).toBe('1')
    expect(wrapper.find('.nav__bell-item').classes()).toContain('nav__bell-item--unread')
    expect(wrapper.find('.nav__bell-error').text()).toContain('标记已读失败')

    await wrapper.find('.nav__bell-item').trigger('click')
    await flushPromises()
    expect(notificationsApi.markNotificationRead).toHaveBeenCalledTimes(2)
    expect(router.currentRoute.value.name).toBe('article')
    expect(wrapper.find('.nav__badge').exists()).toBe(false)
  })

  it('轮询遇 429 Retry-After 时按服务端秒数重排下一次请求', async () => {
    vi.useFakeTimers()
    notificationsApi.listNotifications
      .mockResolvedValueOnce({ items: [], total: 0, unread: 0 })
      .mockRejectedValueOnce(new HttpError(429, '太频繁', { retryAfterSeconds: 120 }))
      .mockResolvedValue({ items: [], total: 0, unread: 0 })
    const { wrapper } = await mountWithRouter(AppNav)
    await vi.advanceTimersByTimeAsync(0)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
    // 服务端要求等待 120s：60s 后不得再次轮询
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(3)
    wrapper.unmount()
    vi.useRealTimers()
  })

  it('等待期内收到更短 Retry-After 不提前缩短已有等待', async () => {
    vi.useFakeTimers()
    notificationsApi.listNotifications
      .mockResolvedValueOnce({ items: [], total: 0, unread: 0 })
      .mockRejectedValueOnce(new HttpError(429, '太频繁', { retryAfterSeconds: 120 }))
      .mockRejectedValueOnce(new HttpError(429, '太频繁', { retryAfterSeconds: 30 }))
      .mockRejectedValueOnce(new HttpError(429, '太频繁', { retryAfterSeconds: 30 }))
      .mockResolvedValue({ items: [], total: 0, unread: 0 })
    const { wrapper } = await mountWithRouter(AppNav)
    await vi.advanceTimersByTimeAsync(0)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(2)
    // 等待期（t=60 -> t=180）内手动打开铃铛触发一次更短 30s 的 429：不得把下一次轮询提前
    await wrapper.find('.nav__bell-btn').trigger('click')
    await vi.advanceTimersByTimeAsync(0)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notificationsApi.listNotifications).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(notificationsApi.listNotifications.mock.calls.length).toBeGreaterThanOrEqual(4)
    wrapper.unmount()
    vi.useRealTimers()
  })
})
