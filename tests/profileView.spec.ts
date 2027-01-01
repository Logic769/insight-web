import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import type { FavoriteItem, HistoryItem, Preferences } from '@/api/account'
import AppPager from '@/components/AppPager.vue'

const accountApi = vi.hoisted(() => ({
  clearHistory: vi.fn(),
  getPreferences: vi.fn(),
  listFavorites: vi.fn(),
  listHistory: vi.fn(),
  removeFavorite: vi.fn(),
  savePreferences: vi.fn(),
}))
const authApi = vi.hoisted(() => ({
  changePassword: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  me: vi.fn(),
}))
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

const PREFS: Preferences = {
  industries: ['next_gen_it'],
  push_enabled: true,
  digest_time: '09:30',
  updated_at: '2026-11-20T00:00:00Z',
}

async function mountProfile(
  path = '/profile',
): Promise<{ wrapper: ReturnType<typeof mount>; router: Router }> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/profile', name: 'profile', component: Blank },
      { path: '/article/:id', name: 'article', component: Blank },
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

async function clickTab(wrapper: ReturnType<typeof mount>, index: number): Promise<void> {
  await wrapper.findAll('.el-tabs__item')[index]!.trigger('click')
  await flushPromises()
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
  accountApi.getPreferences.mockResolvedValue({ ...PREFS })
  accountApi.savePreferences.mockImplementation(async (input: Preferences) => ({ ...input }))
  accountApi.removeFavorite.mockResolvedValue({ removed: true })
  accountApi.clearHistory.mockResolvedValue(undefined)
  authApi.changePassword.mockResolvedValue(undefined)
  industriesApi.listIndustries.mockResolvedValue([
    { id: 'next_gen_it', name: '新一代信息技术', description: '', keywords: [], article_count: 3 },
    { id: 'new_materials', name: '新材料', description: '', keywords: [], article_count: 2 },
  ])
})

describe('ProfileView 个人信息与收藏', () => {
  it('展示个人信息并加载收藏/历史（分页参数 20/0）；收藏支持单条与批量取消', async () => {
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('张小明')
    expect(wrapper.text()).toContain('政策研究室')
    expect(accountApi.listFavorites).toHaveBeenCalledWith(
      20,
      0,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(accountApi.listHistory).toHaveBeenCalledWith(
      20,
      0,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(wrapper.text()).toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('共 25 条')

    // 全选 -> 批量取消收藏（部分失败也要更新成功项并提示）
    await wrapper.find('.panel__toolbar input[type="checkbox"]').setValue(true)
    expect(wrapper.find('.panel__toolbar .el-button--danger').text()).toContain('2')
    accountApi.removeFavorite
      .mockResolvedValueOnce({ removed: true })
      .mockRejectedValueOnce(new Error('x'))
    await wrapper.find('.panel__toolbar .el-button--danger').trigger('click')
    await wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '确认取消')!
      .trigger('click')
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    // f2 的取消失败：保留 f2，不把部分失败误报成全部成功
    expect(wrapper.text()).toContain('收藏公告 f2')
    expect(wrapper.text()).toContain('共 24 条')

    // 单条取消：全部失败时不影响列表
    accountApi.listFavorites.mockResolvedValueOnce({
      items: [favorite('f3')],
      total: 1,
      totalScope: 'exact',
    })
    const second = await mountProfile()
    accountApi.removeFavorite.mockRejectedValueOnce(new Error('失败'))
    const removeBtn = second.wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '取消收藏')
    await removeBtn!.trigger('click')
    await flushPromises()
    expect(second.wrapper.text()).toContain('收藏公告 f3')
  })

  it('取消收藏全部失败也提示且保留列表；当前页删空后自动重取', async () => {
    const { wrapper } = await mountProfile()
    accountApi.removeFavorite.mockRejectedValue(new Error('down'))
    await wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '取消收藏')!
      .trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 f1')

    accountApi.listFavorites.mockReset()
    accountApi.listFavorites.mockResolvedValueOnce({
      items: [favorite('f1'), favorite('f2')],
      total: 25,
      totalScope: 'exact',
    })
    const second = await mountProfile()
    const pager = second.wrapper.findComponent(AppPager)
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({ items: [], total: 5, totalScope: 'exact' })
      .mockResolvedValueOnce({ items: [favorite('f5')], total: 5, totalScope: 'exact' })
      .mockResolvedValueOnce({ items: [favorite('f5')], total: 5, totalScope: 'exact' })
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenLastCalledWith(
      20,
      0,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(second.wrapper.text()).toContain('收藏公告 f5')
    // 分页大小切换重置到第 1 页
    pager.vm.$emit('update:page-size', 50)
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenLastCalledWith(
      50,
      0,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    // 同值/越界页不触发请求
    const callsBefore = accountApi.listFavorites.mock.calls.length
    pager.vm.$emit('update:page', 0)
    pager.vm.$emit('update:page-size', 50)
    await flushPromises()
    expect(accountApi.listFavorites.mock.calls.length).toBe(callsBefore)
  })

  it('收藏加载失败显示错误态；无收藏显示空态；删空当前页且还有其它页时重取', async () => {
    accountApi.listFavorites.mockRejectedValueOnce(new Error('收藏服务不可用'))
    const first = await mountProfile()
    expect(first.wrapper.text()).toContain('收藏服务不可用')
    first.wrapper.unmount()

    accountApi.listFavorites.mockResolvedValue({ items: [], total: 0, totalScope: 'exact' })
    const empty = await mountProfile()
    expect(empty.wrapper.text()).toContain('还没有收藏任何公告')
    empty.wrapper.unmount()

    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('only')],
      total: 21,
      totalScope: 'exact',
    })
    const third = await mountProfile()
    accountApi.removeFavorite.mockResolvedValue({ removed: true })
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites.mockResolvedValueOnce({
      items: [favorite('next')],
      total: 20,
      totalScope: 'exact',
    })
    await third.wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '取消收藏')!
      .trigger('click')
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenCalledWith(
      20,
      0,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(third.wrapper.text()).toContain('收藏公告 next')
  })
})

describe('ProfileView 浏览历史', () => {
  it('历史页展示记录；清空成功与失败路径；分页与分页大小切换', async () => {
    accountApi.listHistory.mockResolvedValue({
      items: [historyItem('h1')],
      total: 25,
      totalScope: 'exact',
    })
    const { wrapper } = await mountProfile()
    await clickTab(wrapper, 1)
    expect(wrapper.text()).toContain('历史公告 h1')
    expect(wrapper.text()).toContain('最近浏览 25 条')

    const pager = wrapper.findComponent(AppPager)
    accountApi.listHistory.mockClear()
    accountApi.listHistory.mockResolvedValue({
      items: [historyItem('h2')],
      total: 25,
      totalScope: 'exact',
    })
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(accountApi.listHistory).toHaveBeenLastCalledWith(
      20,
      20,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    pager.vm.$emit('update:page-size', 50)
    await flushPromises()
    expect(accountApi.listHistory).toHaveBeenLastCalledWith(
      50,
      0,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    const calls = accountApi.listHistory.mock.calls.length
    pager.vm.$emit('update:page', 99)
    pager.vm.$emit('update:page-size', 50)
    await flushPromises()
    expect(accountApi.listHistory.mock.calls.length).toBe(calls)

    // 清空成功（需二次确认）
    await wrapper
      .findAll('button')
      .find((node) => node.text().includes('清空历史'))!
      .trigger('click')
    await wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '确认清空')!
      .trigger('click')
    await flushPromises()
    expect(accountApi.clearHistory).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('还没有浏览记录')

    // 清空失败保留记录
    accountApi.listHistory.mockResolvedValue({
      items: [historyItem('h3')],
      total: 1,
      totalScope: 'exact',
    })
    const second = await mountProfile('/profile?tab=history')
    accountApi.clearHistory.mockRejectedValueOnce(new Error('清空失败原因'))
    await second.wrapper
      .findAll('button')
      .find((node) => node.text().includes('清空历史'))!
      .trigger('click')
    await second.wrapper
      .findAll('button')
      .find((node) => node.text().trim() === '确认清空')!
      .trigger('click')
    await flushPromises()
    expect(second.wrapper.text()).toContain('历史公告 h3')
  })

  it('历史加载失败显示错误态；空历史显示空态', async () => {
    accountApi.listHistory.mockRejectedValueOnce(new Error('历史服务不可用'))
    const first = await mountProfile('/profile?tab=history')
    expect(first.wrapper.text()).toContain('历史服务不可用')
    first.wrapper.unmount()

    accountApi.listHistory.mockResolvedValue({ items: [], total: 0, totalScope: 'exact' })
    const empty = await mountProfile('/profile?tab=history')
    expect(empty.wrapper.text()).toContain('还没有浏览记录')
  })
})

describe('ProfileView 个性化设置', () => {
  it('切到设置 Tab 加载偏好与行业词表；修改并保存成功', async () => {
    const { wrapper } = await mountProfile()
    await clickTab(wrapper, 2)
    expect(accountApi.getPreferences).toHaveBeenCalledTimes(1)
    expect(industriesApi.listIndustries).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('新一代信息技术')
    expect(wrapper.text()).toContain('新材料')

    // 点击行业复选框标记 dirty 并修改 fields
    const industryBoxes = wrapper.findAll('.settings__checks input[type="checkbox"]')
    expect(industryBoxes.length).toBeGreaterThanOrEqual(2)
    await industryBoxes[1]!.setValue(true)
    const saveButton = wrapper.findAll('button').find((node) => node.text().includes('保存设置'))
    expect(saveButton).toBeTruthy()
    await saveButton!.trigger('click')
    await flushPromises()
    expect(accountApi.savePreferences).toHaveBeenCalledWith({
      industries: expect.arrayContaining(['next_gen_it', 'new_materials']),
      push_enabled: true,
      digest_time: '09:30',
    })
    // 保存后再次保存使用最新返回值；保存失败不崩
    accountApi.savePreferences.mockRejectedValueOnce(new Error('保存服务不可用'))
    await saveButton!.trigger('click')
    await flushPromises()
    expect(accountApi.savePreferences).toHaveBeenCalledTimes(2)
    // 再次切回设置不会重复加载已成功过的偏好（未动过时也不覆盖）
    await clickTab(wrapper, 0)
    await clickTab(wrapper, 2)
    expect(accountApi.getPreferences).toHaveBeenCalledTimes(1)
  })

  it('偏好读取失败显示错误并可重试；行业词表失败显示提示', async () => {
    accountApi.getPreferences.mockRejectedValueOnce(new Error('偏好读取失败'))
    industriesApi.listIndustries.mockRejectedValueOnce(new Error('词表挂了'))
    const { wrapper } = await mountProfile('/profile?tab=settings')
    expect(wrapper.text()).toContain('偏好读取失败')
    expect(wrapper.text()).toContain('关注领域加载失败')
    // 切走再切回：失败后允许重试并成功渲染
    await clickTab(wrapper, 0)
    accountApi.getPreferences.mockResolvedValue({ ...PREFS })
    await clickTab(wrapper, 2)
    expect(accountApi.getPreferences).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('新一代信息技术')
  })

  it('推送时间为空时拒绝保存；保存中的重复点击不重复提交', async () => {
    const { wrapper } = await mountProfile('/profile?tab=settings')
    const timePicker = wrapper.findComponent({ name: 'ElTimePicker' })
    if (timePicker.exists()) {
      timePicker.vm.$emit('update:modelValue', null)
      await flushPromises()
    } else {
      const input = wrapper.find('.el-date-editor input')
      await input.setValue('')
      await input.trigger('change')
    }
    const saveButton = wrapper.findAll('button').find((node) => node.text().includes('保存设置'))
    await saveButton!.trigger('click')
    await flushPromises()
    expect(accountApi.savePreferences).not.toHaveBeenCalled()

    // 恢复时间，测试 saving 防重入
    accountApi.getPreferences.mockResolvedValue({ ...PREFS })
    const second = await mountProfile('/profile?tab=settings')
    let resolveSave: (value: Preferences) => void = () => {}
    accountApi.savePreferences.mockImplementationOnce(
      () =>
        new Promise<Preferences>((resolve) => {
          resolveSave = resolve
        }),
    )
    const btn = second.wrapper.findAll('button').find((node) => node.text().includes('保存设置'))
    await btn!.trigger('click')
    await second.wrapper.vm.$nextTick()
    await btn!.trigger('click')
    // 保存中再次点击不重复提交：只发了 1 次
    expect(accountApi.savePreferences).toHaveBeenCalledTimes(1)
    resolveSave({ ...PREFS })
    await flushPromises()
  })
})

describe('ProfileView 修改密码', () => {
  async function fillPassword(
    wrapper: ReturnType<typeof mount>,
    oldPw: string,
    newPw: string,
    confirm: string,
  ) {
    const inputs = wrapper.findAll('.form input')
    expect(inputs.length).toBeGreaterThanOrEqual(3)
    await inputs[0]!.setValue(oldPw)
    await inputs[1]!.setValue(newPw)
    await inputs[2]!.setValue(confirm)
  }

  it('校验顺序：原密码为空 / 新密码不合规 / 与原密码相同 / 两次不一致', async () => {
    const { wrapper } = await mountProfile('/profile?tab=password')
    const submit = () => wrapper.findAll('button').find((node) => node.text().includes('提交修改'))!
    await submit().trigger('click')
    await flushPromises()
    expect(wrapper.find('.form__error').text()).toContain('请输入原密码')

    await fillPassword(wrapper, 'OldPass1!', 'weak', 'weak')
    await submit().trigger('click')
    await flushPromises()
    expect(wrapper.find('.form__error').text()).toContain('新密码不符合复杂度要求')

    await fillPassword(wrapper, 'OldPass1!', 'OldPass1!', 'OldPass1!')
    await submit().trigger('click')
    await flushPromises()
    expect(wrapper.find('.form__error').text()).toContain('新密码不能与原密码相同')

    await fillPassword(wrapper, 'OldPass1!', 'NewPass1!', 'NewPass2!')
    await submit().trigger('click')
    await flushPromises()
    expect(wrapper.find('.form__error').text()).toContain('两次输入的新密码不一致')
    expect(authApi.changePassword).not.toHaveBeenCalled()
  })

  it('修改成功调用接口、清空输入并同步本地 must_change_password=false；失败显示后端错误', async () => {
    const { wrapper } = await mountProfile('/profile?tab=password')
    const submit = () => wrapper.findAll('button').find((node) => node.text().includes('提交修改'))!
    await fillPassword(wrapper, 'OldPass1!', 'NewPass1!', 'NewPass1!')
    await submit().trigger('click')
    await flushPromises()
    expect(authApi.changePassword).toHaveBeenCalledWith({
      current_password: 'OldPass1!',
      new_password: 'NewPass1!',
    })
    const inputs = wrapper.findAll('.form input')
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('')
    expect(useAuthStore().mustChangePassword).toBe(false)

    authApi.changePassword.mockRejectedValueOnce(new Error('原密码不正确'))
    await fillPassword(wrapper, 'OldPass1!', 'NewPass1!', 'NewPass1!')
    await submit().trigger('click')
    await flushPromises()
    expect(wrapper.find('.form__error').text()).toContain('原密码不正确')
  })
})

describe('WP5 Profile 列表加载失败可重试', () => {
  it('收藏/历史加载失败提供重试按钮，点击后成功恢复列表', async () => {
    accountApi.listFavorites.mockRejectedValueOnce(new Error('收藏服务不可用'))
    accountApi.listHistory.mockRejectedValueOnce(new Error('历史服务不可用'))
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('收藏列表加载失败')
    await wrapper.find('.retry-favorites').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('收藏公告 f1')
    await clickTab(wrapper, 1)
    expect(wrapper.text()).toContain('浏览历史加载失败')
    await wrapper.find('.retry-history').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('浏览历史加载失败')
  })

  it('设置读取失败与关注领域词表失败各自可重试', async () => {
    accountApi.getPreferences.mockRejectedValueOnce(new Error('读取失败'))
    industriesApi.listIndustries.mockRejectedValueOnce(new Error('词表失败'))
    const { wrapper } = await mountProfile('/profile?tab=settings')
    expect(wrapper.text()).toContain('读取设置失败')
    await wrapper.find('.retry-preferences').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('读取设置失败')
    expect(wrapper.text()).toContain('词表失败')
    await wrapper.find('.retry-industries').trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('词表失败')
  })
})

describe('ProfileView 静态审查修复：tab URL 同步与偏好未加载保护', () => {
  it('route.query.tab 与页签双向同步，保留其它 query，非法值回退', async () => {
    const { wrapper, router } = await mountProfile('/profile?tab=history&from=mail')
    expect(wrapper.text()).toContain('历史公告 h1')
    expect(router.currentRoute.value.query.tab).toBe('history')

    // 点击页签回写 URL，且不丢掉其它 query
    await clickTab(wrapper, 2)
    await flushPromises()
    expect(router.currentRoute.value.query.tab).toBe('settings')
    expect(router.currentRoute.value.query.from).toBe('mail')
    expect(accountApi.getPreferences).toHaveBeenCalledTimes(1)

    // 外部（前进/后退或直接改 URL）切 tab 时同步到当前面板
    await router.push('/profile?tab=password&from=mail')
    await flushPromises()
    await flushPromises()
    expect(wrapper.text()).toContain('提交修改')

    // 非法值回退默认页签，并规范化 URL，其它 query 保留
    await router.push('/profile?tab=bogus&from=mail')
    await flushPromises()
    await flushPromises()
    expect(router.currentRoute.value.query.tab).toBe('favorites')
    expect(router.currentRoute.value.query.from).toBe('mail')
    expect(wrapper.text()).toContain('收藏公告 f1')
  })

  it('偏好读取失败时隐藏可编辑表单/保存入口，只提供重试；重试成功后恢复', async () => {
    accountApi.getPreferences.mockRejectedValueOnce(new Error('偏好接口不可用'))
    const { wrapper } = await mountProfile('/profile?tab=settings')
    expect(wrapper.text()).toContain('读取设置失败')
    expect(wrapper.find('.retry-preferences').exists()).toBe(true)
    expect(wrapper.find('.settings__checks').exists()).toBe(false)
    expect(wrapper.findAll('button').some((node) => node.text().includes('保存设置'))).toBe(false)
    expect(accountApi.savePreferences).not.toHaveBeenCalled()

    await wrapper.find('.retry-preferences').trigger('click')
    await flushPromises()
    expect(wrapper.find('.settings__checks').exists()).toBe(true)
    expect(wrapper.findAll('button').some((node) => node.text().includes('保存设置'))).toBe(true)
  })
})
