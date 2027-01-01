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
import { HttpError } from '@/api/http'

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
import { STORAGE_KEYS } from '@/utils/storageKeys'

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

describe('LoginView 边界补充', () => {
  it('表单校验未通过时不发登录请求并复位提交态', async () => {
    const { wrapper } = await mountLogin()
    const inputs = wrapper.findAll('input')
    await inputs[0]!.setValue('admin')
    await wrapper.find('form').trigger('submit')
    await flushPromises()
    expect(loginMock).not.toHaveBeenCalled()
    const button = wrapper.findAll('button').find((node) => node.text().includes('登'))
    expect(button?.text()).not.toContain('登录中')
  })

  it('redirect 指向登录页自身时回退到默认页', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: REGULAR_USER })
    const { wrapper, router } = await mountLogin('/login?redirect=/login')
    await fillAndSubmit(wrapper)
    expect(router.currentRoute.value.path).toBe('/')
  })

  it('WP5 脱敏：服务端返回内部堆栈/密钥特征时不直出原始 message', async () => {
    loginMock.mockRejectedValue(new HttpError(401, 'Traceback (most recent call last): token=abc'))
    const { wrapper } = await mountLogin('/login')
    await fillAndSubmit(wrapper)
    expect(wrapper.text()).not.toContain('Traceback')
    expect(wrapper.text()).not.toContain('token=abc')
    expect(wrapper.text()).toContain('登录失败')
  })

  it('WP5 traceId：401 登录失败在安全展示服务端消息的同时展示请求编号', async () => {
    loginMock.mockRejectedValue(
      new HttpError(401, '用户名或密码错误，还可尝试 4 次', { traceId: 'trace-login-9' }),
    )
    const { wrapper } = await mountLogin('/login')
    await fillAndSubmit(wrapper)
    expect(wrapper.find('.el-alert__title').text()).toBe('用户名或密码错误，还可尝试 4 次')
    expect(wrapper.find('.login__trace').text()).toContain('请求编号：trace-login-9')
  })

  it('登录成功但路由跳转异常时显示网络异常文案（Error 与字符串两种）', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: REGULAR_USER })
    const first = await mountLogin()
    const spy1 = vi.spyOn(first.router, 'replace').mockRejectedValue(new Error('route boom'))
    await fillAndSubmit(first.wrapper)
    expect(first.wrapper.text()).toContain('网络异常：route boom')
    spy1.mockRestore()
    first.wrapper.unmount()

    const second = await mountLogin()
    const spy2 = vi.spyOn(second.router, 'replace').mockRejectedValue('bad')
    await fillAndSubmit(second.wrapper)
    expect(second.wrapper.text()).toContain('网络异常，请检查网络后重试')
    spy2.mockRestore()
  })

  it('填写被锁账号显示倒计时、拒绝提交，锁到期自动清除提示并停止计时', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'))
    localStorage.setItem(
      STORAGE_KEYS.AUTH_LOCK,
      JSON.stringify({
        active: '',
        accounts: {
          admin: { failed: 5, lockedUntil: Date.now() + 3000 },
        },
      }),
    )
    const router = makeRouter()
    await router.push('/login')
    await router.isReady()
    const pinia = createPinia()
    setActivePinia(pinia)
    const wrapper = mount(LoginView, {
      global: { plugins: [router, pinia], stubs: { RouterLink: false } },
    })
    await wrapper.vm.$nextTick()
    const inputs = wrapper.findAll('input')
    await inputs[0]!.setValue('admin')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('账号已锁定')

    await wrapper.find('form').trigger('submit')
    await wrapper.vm.$nextTick()
    expect(loginMock).not.toHaveBeenCalled()
    // 锁定期内表单错误被 warning 条替代，提交按钮禁用
    expect(wrapper.find('.login__submit').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('账号已锁定，请 1 分钟后再试')

    vi.advanceTimersByTime(3100)
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('账号已锁定')
    expect(wrapper.find('.login__submit').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
    vi.useRealTimers()
  })
})
