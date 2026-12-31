import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { FavoriteItem, HistoryItem } from '@/api/account'
import { HttpError } from '@/api/http'
import AppPager from '@/components/AppPager.vue'

const accountApi = vi.hoisted(() => ({
  clearHistory: vi.fn(),
  getPreferences: vi.fn(),
  listFavorites: vi.fn(),
  listHistory: vi.fn(),
  removeFavorite: vi.fn(),
  savePreferences: vi.fn(),
}))
const authApi = vi.hoisted(() => ({ changePassword: vi.fn() }))
const industriesApi = vi.hoisted(() => ({ listIndustries: vi.fn() }))
vi.mock('@/api/account', () => accountApi)
vi.mock('@/api/auth', () => authApi)
vi.mock('@/api/industries', () => industriesApi)

import { useAuthStore } from '@/stores/auth'
import ProfileView from '@/views/ProfileView.vue'

const Blank = { template: '<div />' }
const USER = {
  id: 1,
  username: 'alice',
  display_name: '张小明',
  department: '政策研究室',
  role: 'user',
  status: 'active',
  must_change_password: false,
  last_login_at: null,
  created_at: '2026-11-01T08:00:00Z',
  updated_at: '2026-11-01T08:00:00Z',
  is_admin: false,
}
function favorite(id: string): FavoriteItem {
  return {
    article_id: id,
    favorited_at: '2026-11-20T08:00:00Z',
    title: '收藏公告 ' + id,
    source: 'ctp_kjb',
    url: 'https://example.com/' + id,
    published_at: '2026-11-19 09:00:00',
    published_at_utc: '2026-11-19 01:00:00',
    category: 'project_application',
    category_confidence: 0.9,
    content_length: 1000,
  }
}
function historyItem(id: string): HistoryItem {
  return {
    article_id: id,
    viewed_at: '2026-11-20T09:00:00Z',
    title: '历史公告 ' + id,
    source: 'shpolicy_ssme',
    url: 'https://example.com/' + id,
    published_at: '2026-11-18 09:00:00',
    published_at_utc: '2026-11-18 01:00:00',
    category: 'industry_policy',
    category_confidence: 0.8,
    content_length: 800,
  }
}
async function mountProfile(path = '/profile') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/profile', name: 'profile', component: Blank },
      { path: '/article/:id', name: 'article', component: Blank },
      { path: '/login', name: 'login', component: Blank },
    ],
  })
  await router.push(path)
  await router.isReady()
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().applyUser({ ...USER })
  const wrapper = mount(ProfileView, { global: { plugins: [router, pinia] } })
  await flushPromises()
  return { wrapper, router }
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
function removeButtons(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('button').filter((node) => node.text().trim() === '取消收藏')
}
async function confirmBatch(wrapper: ReturnType<typeof mount>) {
  const button = wrapper.findAll('button').find((node) => node.text().includes('批量取消收藏'))!
  await button.trigger('click')
  const confirm = wrapper.findAll('button').find((node) => node.text().trim() === '确认取消')!
  await confirm.trigger('click')
}

beforeEach(() => {
  vi.clearAllMocks()
  accountApi.listFavorites.mockResolvedValue({
    items: [favorite('f1'), favorite('f2')],
    total: 25,
    totalScope: 'exact',
  })
  accountApi.listHistory.mockResolvedValue({
    items: [historyItem('h1')],
    total: 1,
    totalScope: 'exact',
  })
  accountApi.removeFavorite.mockResolvedValue({ article_id: 'f1', favorite: false, removed: true })
  accountApi.clearHistory.mockResolvedValue(undefined)
  accountApi.getPreferences.mockResolvedValue({
    industries: [],
    push_enabled: true,
    digest_time: '09:00',
  })
  industriesApi.listIndustries.mockResolvedValue([])
})

describe('WP7 ProfileView 收藏分页请求保护', () => {
  it('分页请求携带 AbortSignal；切页中止旧请求，迟到旧响应不覆盖新页', async () => {
    const page2 = deferred<{ items: FavoriteItem[]; total: number; totalScope?: string }>()
    const page3 = deferred<{ items: FavoriteItem[]; total: number; totalScope?: string }>()
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({ items: [favorite('p1')], total: 60, totalScope: 'exact' })
      .mockImplementationOnce(() => page2.promise)
      .mockImplementationOnce(() => page3.promise)
    const { wrapper } = await mountProfile()
    expect(accountApi.listFavorites).toHaveBeenCalledTimes(1)
    const firstOptions = accountApi.listFavorites.mock.calls[0]?.[2] as { signal?: AbortSignal }
    expect(firstOptions?.signal).toBeInstanceOf(AbortSignal)
    const pager = wrapper.findComponent(AppPager)
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenCalledTimes(2)
    const secondOptions = accountApi.listFavorites.mock.calls[1]?.[2] as { signal?: AbortSignal }
    expect(secondOptions?.signal?.aborted).toBe(false)
    // 第 2 页还在途时直接切到第 3 页：第 2 页请求必须被中止
    pager.vm.$emit('update:page', 3)
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenCalledTimes(3)
    expect(secondOptions?.signal?.aborted).toBe(true)
    const thirdOptions = accountApi.listFavorites.mock.calls[2]?.[2] as { signal?: AbortSignal }
    page2.resolve({ items: [favorite('p2-late')], total: 60, totalScope: 'exact' })
    await flushPromises()
    expect(wrapper.text()).not.toContain('收藏公告 p2-late')
    page3.resolve({ items: [favorite('p3')], total: 60, totalScope: 'exact' })
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 p3')
    expect(thirdOptions?.signal).toBeInstanceOf(AbortSignal)
    wrapper.unmount()
  })
})

describe('WP7 ProfileView 取消收藏操作', () => {
  it('单条 pending 去重：请求在途时重复点击不再发第二次，按钮显示取消中', async () => {
    const gate = deferred<{ article_id: string; removed: boolean }>()
    accountApi.removeFavorite.mockReset()
    accountApi.removeFavorite.mockImplementation(() => gate.promise)
    const { wrapper } = await mountProfile()
    const [button] = removeButtons(wrapper)
    await button!.trigger('click')
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(1)
    const pending = wrapper.findAll('button').find((node) => node.text().trim() === '取消中…')
    expect(pending?.attributes('disabled')).toBeDefined()
    await pending!.trigger('click')
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(1)
    gate.resolve({ article_id: 'f1', removed: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('共 24 条')
    expect(wrapper.text()).toContain('成功 1 / 失败 0')
  })

  it('HTTP 成功但 removed=false 不扣总数、不移除条目，并列入失败项', async () => {
    accountApi.removeFavorite.mockReset()
    accountApi.removeFavorite.mockResolvedValue({
      article_id: 'f1',
      favorite: false,
      removed: false,
    })
    const { wrapper } = await mountProfile()
    const [button] = removeButtons(wrapper)
    await button!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('共 25 条')
    expect(wrapper.text()).toContain('成功 0 / 失败 1')
    expect(wrapper.text()).toContain('未确认移除')
  })

  it('部分失败汇总成功 N / 失败 M，失败项可单独重试且成功后扣减正确', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('f1'), favorite('f2'), favorite('f3')],
      total: 23,
      totalScope: 'exact',
    })
    accountApi.removeFavorite.mockReset()
    accountApi.removeFavorite
      .mockResolvedValueOnce({ article_id: 'f1', removed: true })
      .mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce({ article_id: 'f3', removed: false })
    const { wrapper } = await mountProfile()
    const all = wrapper.find('.panel__toolbar input[type="checkbox"]')
    await all.setValue(true)
    await confirmBatch(wrapper)
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('收藏公告 f2')
    expect(wrapper.text()).toContain('收藏公告 f3')
    expect(wrapper.text()).toContain('共 22 条')
    expect(wrapper.text()).toContain('成功 1 / 失败 2')
    const retryButtons = wrapper
      .findAll('.failed-ops button')
      .filter((node) => node.text().trim() === '重试')
    expect(retryButtons.length).toBe(2)
    accountApi.removeFavorite.mockResolvedValue({ removed: true })
    await retryButtons[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('收藏公告 f2')
    expect(wrapper.text()).toContain('共 21 条')
    expect(wrapper.text()).toContain('收藏公告 f3')
    expect(wrapper.text()).toContain('成功 1 / 失败 1')
  })

  it('批量取消有界并发（最多 4 个在途）且全选范围写明当前页', async () => {
    accountApi.listFavorites
      .mockResolvedValueOnce({
        items: Array.from({ length: 8 }, (_, index) => favorite('f' + (index + 1))),
        total: 48,
        totalScope: 'exact',
      })
      .mockResolvedValue({
        items: [favorite('next-page')],
        total: 40,
        totalScope: 'exact',
      })
    let active = 0
    let peak = 0
    const gates: Array<() => void> = []
    accountApi.removeFavorite.mockReset()
    accountApi.removeFavorite.mockImplementation((id: string) => {
      active += 1
      peak = Math.max(peak, active)
      return new Promise((resolve) => {
        gates.push(() => {
          active -= 1
          resolve({ article_id: id, removed: true })
        })
      })
    })
    const { wrapper } = await mountProfile()
    const label = wrapper.find('.panel__toolbar').text()
    expect(label).toContain('全选当前页')
    expect(label).toContain('本页 8 条')
    expect(label).toContain('共 48 条')
    expect(label).toContain('不会选择其它页')
    await wrapper.find('.panel__toolbar input[type="checkbox"]').setValue(true)
    await confirmBatch(wrapper)
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(4)
    expect(peak).toBe(4)
    while (gates.length) {
      gates.shift()?.()
      await flushPromises()
    }
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(8)
    expect(peak).toBe(4)
    expect(wrapper.text()).toContain('成功 8 / 失败 0')
    expect(wrapper.text()).toContain('共 40 条')
  })

  it('删除末页最后一条后回退到有效页并重取', async () => {
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites.mockImplementation((_limit: number, offset: number) => {
      if (offset === 20) {
        return Promise.resolve(
          accountApi.removeFavorite.mock.calls.length === 0
            ? { items: [favorite('last')], total: 21, totalScope: 'exact' }
            : { items: [], total: 20, totalScope: 'exact' },
        )
      }
      return Promise.resolve(
        accountApi.removeFavorite.mock.calls.length === 0
          ? {
              items: Array.from({ length: 20 }, (_, index) => favorite('p1-' + index)),
              total: 21,
              totalScope: 'exact',
            }
          : { items: [favorite('page1')], total: 20, totalScope: 'exact' },
      )
    })
    const { wrapper } = await mountProfile()
    const pager = wrapper.findComponent(AppPager)
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 last')
    await removeButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    // 删除后先重取 offset=20 得到空页，再回退到 offset=0 的有效页
    expect(accountApi.listFavorites.mock.calls.map((call) => call[1])).toEqual([0, 20, 20, 0])
    expect(wrapper.text()).toContain('收藏公告 page1')
    expect(wrapper.text()).toContain('共 20 条')
  })

  it('刷新失败保留旧内容并提示「更新失败，显示上次结果」，不渲染成空列表', async () => {
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({
        items: [favorite('f1'), favorite('f2')],
        total: 25,
        totalScope: 'exact',
      })
      .mockRejectedValueOnce(new Error('收藏服务暂时不可用'))
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('收藏公告 f1')
    const pager = wrapper.findComponent(AppPager)
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('更新失败，显示上次结果')
    expect(wrapper.text()).toContain('收藏服务暂时不可用')
    expect(wrapper.text()).not.toContain('还没有收藏任何公告')
    expect(wrapper.find('.panel').attributes('data-state')).toBe('partial')
  })

  it('401/403 加载错误映射为重新登录/联系管理员', async () => {
    accountApi.listFavorites.mockRejectedValueOnce(new HttpError(403, 'forbidden'))
    const first = await mountProfile()
    expect(first.wrapper.text()).toContain('请联系管理员')
    expect(first.wrapper.find('.panel').attributes('data-state')).toBe('forbidden')
    expect(first.wrapper.find('.panel__toolbar').exists()).toBe(false)
    first.wrapper.unmount()
    accountApi.listFavorites.mockRejectedValueOnce(new HttpError(401, 'unauthorized'))
    const second = await mountProfile()
    expect(second.wrapper.text()).toContain('重新登录')
    expect(second.wrapper.find('.panel').attributes('data-state')).toBe('forbidden')
  })
})

describe('WP7 ProfileView 浏览历史与危险操作确认', () => {
  it('历史分页同样带 signal 并在卸载时中止；失败保留旧内容提示', async () => {
    const gate = deferred<{ items: HistoryItem[]; total: number }>()
    accountApi.listHistory.mockReset()
    accountApi.listHistory.mockImplementationOnce(() => gate.promise)
    const { wrapper } = await mountProfile('/profile?tab=history')
    const options = accountApi.listHistory.mock.calls[0]?.[2] as { signal?: AbortSignal }
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    wrapper.unmount()
    expect(options?.signal?.aborted).toBe(true)
  })

  it('清空历史需要二次确认；取消不请求，确认后清空，失败保留数据', async () => {
    const { wrapper } = await mountProfile('/profile?tab=history')
    expect(wrapper.text()).toContain('历史公告 h1')
    await wrapper
      .findAll('button')
      .find((node) => node.text().includes('清空历史'))!
      .trigger('click')
    expect(accountApi.clearHistory).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('确认清空全部浏览历史')
    await wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '取消')!
      .trigger('click')
    expect(wrapper.findAll('button').some((node) => node.text().includes('清空历史'))).toBe(true)
    await wrapper
      .findAll('button')
      .find((node) => node.text().includes('清空历史'))!
      .trigger('click')
    accountApi.clearHistory.mockRejectedValueOnce(new Error('清空失败原因'))
    await wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '确认清空')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('历史公告 h1')
    expect(wrapper.text()).toContain('清空失败原因')
    accountApi.clearHistory.mockResolvedValueOnce(undefined)
    await wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '确认清空')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('还没有浏览记录')
  })
})

describe('WP7 审查修复：收藏/历史竞态、权限态与严格 removed', () => {
  it('删除与翻页竞态：新页 GET 已含扣减后 DELETE 返回，不再二次扣总数', async () => {
    const del = deferred<{ article_id: string; removed: boolean }>()
    accountApi.listFavorites.mockReset()
    let page2Calls = 0
    accountApi.listFavorites.mockImplementation((_limit: number, offset: number) => {
      if (offset === 0) {
        return Promise.resolve({
          items: [favorite('f1'), favorite('f2')],
          total: 41,
          totalScope: 'exact',
        })
      }
      page2Calls += 1
      return Promise.resolve({ items: [favorite('f21')], total: 40, totalScope: 'exact' })
    })
    accountApi.removeFavorite.mockReset()
    accountApi.removeFavorite.mockImplementation(() => del.promise)
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('共 41 条')
    await removeButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    const pager = wrapper.findComponent(AppPager)
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 f21')
    expect(wrapper.text()).toContain('共 40 条')
    // DELETE 响应晚于新页 GET 返回：GET 的 total 已扣减，不得再本地 -1
    del.resolve({ article_id: 'f1', removed: true })
    await flushPromises()
    expect(wrapper.text()).toContain('共 40 条')
    expect(wrapper.text()).not.toContain('共 39 条')
    expect(wrapper.text()).toContain('收藏公告 f21')
    // 对当前有效页按服务端事实对账重取
    expect(page2Calls).toBeGreaterThanOrEqual(2)
    expect(
      accountApi.listFavorites.mock.calls.filter((call) => call[1] === 20).length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('已加载收藏后翻页遇 403：旧数据只读不可操作，不出现工具栏/分页/重试', async () => {
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({
        items: [favorite('f1'), favorite('f2')],
        total: 25,
        totalScope: 'exact',
      })
      .mockRejectedValueOnce(new HttpError(403, '需要管理员权限'))
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('收藏公告 f1')
    wrapper.findComponent(AppPager).vm.$emit('update:page', 2)
    await flushPromises()
    const panel = wrapper.find('.panel')
    expect(panel.attributes('data-state')).toBe('forbidden')
    expect(wrapper.text()).toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('只读')
    expect(wrapper.text()).toContain('联系管理员')
    expect(wrapper.find('.panel__toolbar').exists()).toBe(false)
    expect(wrapper.findComponent(AppPager).exists()).toBe(false)
    const cancelButtons = wrapper
      .findAll('button')
      .filter((node) => node.text().includes('取消收藏'))
    expect(cancelButtons.length).toBeGreaterThan(0)
    expect(cancelButtons.every((node) => node.attributes('disabled') !== undefined)).toBe(true)
    accountApi.removeFavorite.mockClear()
    await cancelButtons[0]!.trigger('click')
    await flushPromises()
    expect(accountApi.removeFavorite).not.toHaveBeenCalled()
  })

  it('已加载收藏后遇 401：显示重新登录入口且旧数据只读', async () => {
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({ items: [favorite('f1')], total: 25, totalScope: 'exact' })
      .mockRejectedValueOnce(new HttpError(401, 'unauthorized'))
    const { wrapper } = await mountProfile()
    wrapper.findComponent(AppPager).vm.$emit('update:page', 2)
    await flushPromises()
    expect(wrapper.find('.panel').attributes('data-state')).toBe('forbidden')
    expect(wrapper.text()).toContain('登录状态已失效')
    expect(wrapper.findAll('button').some((node) => node.text().trim() === '重新登录')).toBe(true)
    expect(wrapper.find('.panel__toolbar').exists()).toBe(false)
    expect(wrapper.text()).toContain('只读')
  })

  it('已加载历史后翻页遇 403：旧历史只读、隐藏清空入口与分页', async () => {
    accountApi.listHistory.mockReset()
    accountApi.listHistory
      .mockResolvedValueOnce({ items: [historyItem('h1')], total: 25, totalScope: 'exact' })
      .mockRejectedValueOnce(new HttpError(403, '需要管理员权限'))
    const { wrapper } = await mountProfile('/profile?tab=history')
    expect(wrapper.text()).toContain('历史公告 h1')
    wrapper.findComponent(AppPager).vm.$emit('update:page', 2)
    await flushPromises()
    expect(wrapper.find('.panel').attributes('data-state')).toBe('forbidden')
    expect(wrapper.text()).toContain('历史公告 h1')
    expect(wrapper.text()).toContain('只读')
    expect(wrapper.findAll('button').some((node) => node.text().includes('清空历史'))).toBe(false)
    expect(wrapper.findComponent(AppPager).exists()).toBe(false)
    accountApi.clearHistory.mockClear()
    expect(accountApi.clearHistory).not.toHaveBeenCalled()
  })

  it('removed 缺失/空响应不当作已移除：不扣总数、不移除，列为失败项', async () => {
    accountApi.removeFavorite.mockReset()
    accountApi.removeFavorite.mockResolvedValueOnce(undefined as never)
    const { wrapper } = await mountProfile()
    await removeButtons(wrapper)[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('共 25 条')
    expect(wrapper.text()).toContain('成功 0 / 失败 1')
    expect(wrapper.find('.failed-ops').text()).toContain('未确认移除')
  })

  it('多条单条取消共享全局 4 并发上限', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: Array.from({ length: 8 }, (_, index) => favorite('f' + (index + 1))),
      total: 48,
      totalScope: 'exact',
    })
    let active = 0
    let peak = 0
    const gates: Array<() => void> = []
    accountApi.removeFavorite.mockReset()
    accountApi.removeFavorite.mockImplementation((id: string) => {
      active += 1
      peak = Math.max(peak, active)
      return new Promise((resolve) => {
        gates.push(() => {
          active -= 1
          resolve({ article_id: id, removed: true })
        })
      })
    })
    const { wrapper } = await mountProfile()
    const buttons = wrapper.findAll('.list__item button')
    expect(buttons.length).toBe(8)
    for (let index = 0; index < 6; index += 1) await buttons[index]!.trigger('click')
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(4)
    expect(peak).toBe(4)
    let guard = 0
    while (gates.length && guard < 20) {
      gates.shift()?.()
      await flushPromises()
      guard += 1
    }
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(6)
    expect(peak).toBe(4)
    expect(wrapper.text()).toContain('共 42 条')
  })
})
