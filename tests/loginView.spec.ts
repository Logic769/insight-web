/**
 * 登录页与路由守卫的关键行为：
 * - 临时密码账号登录后必须先去个人中心改密
 * - redirect 只允许站内路径，且管理员入口保留 redirect
 * - 未登录访问 /403 不再被送去登录页；must_change_password 被守卫拦到改密页
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'

const loginMock = vi.fn()
const logoutMock = vi.fn()
const meMock = vi.fn()

vi.mock('@/api/auth', () => ({
  login: (...args: unknown[]) => loginMock(...args),
  logout: (...args: unknown[]) => logoutMock(...args),
  me: (...args: unknown[]) => meMock(...args),
}))

import LoginView from '@/views/LoginView.vue'
import { useAuthStore } from '@/stores/auth'

const Blank = { template: '<div />' }

const USER = {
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
}

const REGULAR_USER = {
  ...USER,
  id: 2,
  username: 'alice',
  display_name: 'Alice',
  role: 'user',
  is_admin: false,
}

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/login', name: 'login', component: Blank },
      { path: '/admin-login', name: 'admin-login', component: Blank },
      { path: '/admin', name: 'admin', component: Blank },
      { path: '/profile', name: 'profile', component: Blank },
      { path: '/search', name: 'search', component: Blank },
    ],
  })
}

async function mountLogin(path = '/login') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const pinia = createPinia()
  setActivePinia(pinia)
  // 用真实 RouterLink，才能验证管理员入口链接携带的 redirect 参数
  const wrapper = mount(LoginView, {
    global: { plugins: [router, pinia], stubs: { RouterLink: false } },
  })
  await flushPromises()
  return { wrapper, router }
}

async function fillAndSubmit(wrapper: Awaited<ReturnType<typeof mountLogin>>['wrapper']) {
  const inputs = wrapper.findAll('input')
  await inputs[0]!.setValue('admin')
  await inputs[1]!.setValue('secret123')
  await wrapper.find('form').trigger('submit')
  await flushPromises()
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  loginMock.mockReset()
  logoutMock.mockReset()
  meMock.mockReset()
})

describe('LoginView', () => {
  it('临时密码账号登录后进入个人中心改密页', async () => {
    loginMock.mockResolvedValue({
      token: 'tok-1',
      expires_at: '',
      user: { ...REGULAR_USER, must_change_password: true },
    })
    const { wrapper, router } = await mountLogin()
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.name).toBe('profile')
    expect(router.currentRoute.value.query.tab).toBe('password')
  })

  it('管理员入口登录成功后进入控制台', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: USER })
    const { wrapper, router } = await mountLogin('/admin-login')
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.path).toBe('/admin')
  })

  it('管理员临时密码账号从管理员入口登录后先去改密', async () => {
    loginMock.mockResolvedValue({
      token: 'tok-1',
      expires_at: '',
      user: { ...USER, must_change_password: true },
    })
    const { wrapper, router } = await mountLogin('/admin-login')
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.name).toBe('profile')
    expect(router.currentRoute.value.query.tab).toBe('password')
  })

  it('管理员账号从普通入口登录会被拒绝并引导到管理员入口', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: USER })
    logoutMock.mockResolvedValue(undefined)
    const { wrapper, router } = await mountLogin('/login')
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.name).toBe('login')
    expect(wrapper.text()).toContain('请点击「管理员登录」')
    expect(useAuthStore().isLoggedIn).toBe(false)
  })

  it('站外 redirect 被忽略，回退到站内默认页', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: REGULAR_USER })
    const { wrapper, router } = await mountLogin('/login?redirect=//evil.example/x')
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('站内 redirect 被保留', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: REGULAR_USER })
    const { wrapper, router } = await mountLogin('/login?redirect=/search?q=申报')
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.path).toBe('/search')
    expect(router.currentRoute.value.query.q).toBe('申报')
  })

  it('管理员入口链接保留 redirect 参数', async () => {
    const { wrapper } = await mountLogin('/login?redirect=/search?q=abc')
    const link = wrapper.find('.login__admin-entry')
    const href = decodeURIComponent(link.attributes('href') ?? '')
    expect(href).toContain('/admin-login')
    expect(href).toContain('redirect=/search?q=abc')
  })

  it('非管理员从管理员入口登录会被清会话并提示', async () => {
    loginMock.mockResolvedValue({
      token: 'tok-1',
      expires_at: '',
      user: { ...USER, role: 'user', is_admin: false },
    })
    logoutMock.mockResolvedValue(undefined)
    const { wrapper, router } = await mountLogin('/admin-login')
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.name).toBe('admin-login')
    expect(wrapper.text()).toContain('没有管理员权限')
    expect(useAuthStore().isLoggedIn).toBe(false)
  })

  it('普通登录页展示管理员入口，点击后切换到管理员表单', async () => {
    const { wrapper, router } = await mountLogin('/login')
    expect(wrapper.text()).toContain('政策情报与项目申报智能助手')
    const link = wrapper.find('.login__admin-entry')
    expect(link.text()).toContain('管理员登录')

    await link.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('admin-login')
    expect(wrapper.text()).toContain('管理员账号')
    expect(wrapper.text()).toContain('登录管理控制台')
    expect(wrapper.text()).toContain('返回普通登录')
  })

  it('管理员入口的返回链接保留 redirect 参数', async () => {
    const { wrapper } = await mountLogin('/admin-login?redirect=/admin/users')
    const link = wrapper.find('.login__admin-entry')
    const href = decodeURIComponent(link.attributes('href') ?? '')
    expect(href).toContain('/login')
    expect(href).toContain('redirect=/admin/users')
  })

  it('切换登录入口会清空输入与上一次的错误提示', async () => {
    loginMock.mockRejectedValue(new Error('boom'))
    const { wrapper, router } = await mountLogin('/login')
    await fillAndSubmit(wrapper)
    expect(wrapper.text()).toContain('网络异常')

    await router.push('/admin-login')
    await flushPromises()
    const inputs = wrapper.findAll('input')
    expect((inputs[0]!.element as HTMLInputElement).value).toBe('')
    expect((inputs[1]!.element as HTMLInputElement).value).toBe('')
    expect(wrapper.text()).not.toContain('网络异常')
  })

  it('提交中禁用入口切换，迟到响应不会污染新入口', async () => {
    let rejectLogin: (reason?: unknown) => void = () => {}
    loginMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectLogin = reject
        }),
    )
    const { wrapper, router } = await mountLogin('/login')
    const inputs = wrapper.findAll('input')
    await inputs[0]!.setValue('alice')
    await inputs[1]!.setValue('secret123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('.login__submit').text()).toContain('登录中')
    const entry = wrapper.find('.login__admin-entry')
    expect(entry.element.tagName).toBe('SPAN')
    expect(entry.attributes('aria-disabled')).toBe('true')

    // 浏览器前进/后退等程序化跳转仍可能切换入口
    await router.push('/admin-login')
    await flushPromises()
    rejectLogin(new Error('boom'))
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('.login__submit').text()).not.toContain('登录中')
    expect(wrapper.text()).not.toContain('网络异常')
  })

  it('提交中切换入口后迟到的成功响应会清掉会话', async () => {
    let resolveLogin: (value: unknown) => void = () => {}
    loginMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLogin = resolve
        }),
    )
    logoutMock.mockResolvedValue(undefined)
    const { wrapper, router } = await mountLogin('/login')
    const inputs = wrapper.findAll('input')
    await inputs[0]!.setValue('alice')
    await inputs[1]!.setValue('secret123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await flushPromises()

    await router.push('/admin-login')
    await flushPromises()
    resolveLogin({ token: 'tok-1', expires_at: '', user: REGULAR_USER })
    await flushPromises()
    await flushPromises()
    expect(logoutMock).toHaveBeenCalled()
    expect(useAuthStore().isLoggedIn).toBe(false)
    expect(router.currentRoute.value.name).toBe('admin-login')
    expect(wrapper.find('.login__submit').text()).not.toContain('登录中')
  })

  it('提交中切换入口不再复位提交态，旧请求在途时不能发起第二次登录', async () => {
    let resolveLogin: (value: unknown) => void = () => {}
    loginMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLogin = resolve
        }),
    )
    const { wrapper, router } = await mountLogin('/login')
    const inputs = wrapper.findAll('input')
    await inputs[0]!.setValue('alice')
    await inputs[1]!.setValue('secret123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    await flushPromises()

    await router.push('/admin-login')
    await flushPromises()
    expect(wrapper.find('.login__submit').text()).toContain('登录中')

    const adminInputs = wrapper.findAll('input')
    await adminInputs[0]!.setValue('admin')
    await adminInputs[1]!.setValue('secret123')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(loginMock).toHaveBeenCalledTimes(1)

    resolveLogin({ token: 'tok-1', expires_at: '', user: REGULAR_USER })
    await flushPromises()
    await flushPromises()
  })

  it('validate 未返回时同步二次提交只发一次登录请求', async () => {
    loginMock.mockImplementation(() => new Promise(() => {}))
    const { wrapper } = await mountLogin('/login')
    const inputs = wrapper.findAll('input')
    await inputs[0]!.setValue('alice')
    await inputs[1]!.setValue('secret123')
    void wrapper.find('form').trigger('submit')
    void wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(loginMock).toHaveBeenCalledTimes(1)
  })
})
