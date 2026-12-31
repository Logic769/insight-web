/**
 * 路由守卫边界：/403 公开、临时密码账号强制改密、角色校验、已登录访问登录入口。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { STORAGE_KEYS } from '@/utils/storageKeys'

vi.mock('@/api/auth', () => ({ login: vi.fn(), logout: vi.fn(), me: vi.fn() }))
// 守卫测试只关心路由跳转，不加载真实视图（AdminView 还会拖进 echarts），避免全量并行跑时超时
const Blank = { template: '<div />' }
vi.mock('@/views/LoginView.vue', () => ({ default: Blank }))
vi.mock('@/views/HomeView.vue', () => ({ default: Blank }))
vi.mock('@/views/CategoryView.vue', () => ({ default: Blank }))
vi.mock('@/views/SearchView.vue', () => ({ default: Blank }))
vi.mock('@/views/ArticleView.vue', () => ({ default: Blank }))
vi.mock('@/views/ProfileView.vue', () => ({ default: Blank }))
vi.mock('@/views/AdminView.vue', () => ({ default: Blank }))
vi.mock('@/views/JobsView.vue', () => ({ default: Blank }))
vi.mock('@/views/ForbiddenView.vue', () => ({ default: Blank }))
vi.mock('@/views/NotFoundView.vue', () => ({ default: Blank }))

import router from '@/router'

const BASE_USER = {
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
}

function signIn(overrides: Partial<typeof BASE_USER> = {}) {
  localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, 'tok')
  localStorage.setItem(STORAGE_KEYS.AUTH_USER, JSON.stringify({ ...BASE_USER, ...overrides }))
}

beforeEach(async () => {
  localStorage.clear()
  setActivePinia(createPinia())
  // 把当前位置重置到公开页，避免上一个用例的登录态影响导航起点
  await router.replace('/403')
})

describe('router guard', () => {
  it('未登录也可以访问 /403，不会被重定向到登录页', async () => {
    await router.push('/403')
    expect(router.currentRoute.value.name).toBe('forbidden')
  })

  it('未登录访问受保护页会带上 redirect 去登录页', async () => {
    await router.push('/search?q=abc')
    expect(router.currentRoute.value.name).toBe('login')
    expect(router.currentRoute.value.query.redirect).toBe('/search?q=abc')
  })

  it('普通用户访问 /admin 被送到 /403', async () => {
    signIn({ role: 'user' })
    setActivePinia(createPinia())
    await router.push('/admin')
    expect(router.currentRoute.value.name).toBe('forbidden')
    expect(router.currentRoute.value.query.from).toBe('/admin')
  })

  it('管理员可以进入 /admin', async () => {
    signIn({ role: 'admin', is_admin: true })
    setActivePinia(createPinia())
    await router.push('/admin')
    expect(router.currentRoute.value.name).toBe('admin')
  })

  it('临时密码账号访问任何页面都被送到个人中心改密页', async () => {
    signIn({ must_change_password: true })
    setActivePinia(createPinia())
    await router.push('/search')
    expect(router.currentRoute.value.name).toBe('profile')
    expect(router.currentRoute.value.query.tab).toBe('password')
  })

  it('已登录访问 /admin-login：管理员进控制台，普通用户回首页', async () => {
    signIn({ role: 'admin', is_admin: true })
    setActivePinia(createPinia())
    await router.push('/admin-login')
    expect(router.currentRoute.value.name).toBe('admin')

    localStorage.clear()
    signIn({ role: 'user' })
    setActivePinia(createPinia())
    await router.push('/admin-login')
    expect(router.currentRoute.value.name).toBe('home')
  })

  it('管理员可访问作业状态页 /jobs，普通用户被送到 403', async () => {
    signIn({ role: 'admin', is_admin: true })
    setActivePinia(createPinia())
    await router.push('/jobs')
    expect(router.currentRoute.value.name).toBe('jobs')

    localStorage.clear()
    signIn({ role: 'user' })
    setActivePinia(createPinia())
    await router.push('/403')
    await router.push('/jobs')
    expect(router.currentRoute.value.name).toBe('forbidden')
    expect(router.currentRoute.value.query.from).toBe('/jobs')
  })

  it('已登录访问 /login 直接回首页', async () => {
    signIn({ role: 'user' })
    setActivePinia(createPinia())
    await router.push('/login')
    expect(router.currentRoute.value.name).toBe('home')
  })

  it('临时密码账号访问个人中心改密页不会被循环重定向', async () => {
    signIn({ must_change_password: true })
    setActivePinia(createPinia())
    await router.push('/profile?tab=password')
    expect(router.currentRoute.value.name).toBe('profile')
    expect(router.currentRoute.value.query.tab).toBe('password')
  })

  it('各业务路由懒加载成功并统一设置文档标题', async () => {
    signIn({ role: 'admin', is_admin: true })
    setActivePinia(createPinia())
    for (const [path, name, title] of [
      ['/', 'home', '首页'],
      ['/category', 'category', '分类浏览'],
      ['/search', 'search', '信息检索'],
      ['/article/a1', 'article', '公告详情'],
      ['/profile', 'profile', '个人中心'],
      ['/jobs', 'jobs', '作业状态'],
      ['/not-exist-page', 'not-found', '页面不存在'],
      ['/403', 'forbidden', '无访问权限'],
    ] as const) {
      await router.push(path)
      expect(router.currentRoute.value.name).toBe(name)
      expect(document.title).toContain(title)
    }
  })
})
