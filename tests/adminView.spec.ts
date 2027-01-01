/**
 * 管理控制台 Tab 状态隔离测试。
 * 守护：统计加载失败/仍在加载时不得污染其它 Tab；站点动作失败不得写到切换后的 Tab。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const adminApi = vi.hoisted(() => ({
  getAdminStats: vi.fn(),
  listAdminSites: vi.fn(),
  createAdminSite: vi.fn(),
  updateAdminSite: vi.fn(),
  deleteAdminSite: vi.fn(),
  listAdminUsers: vi.fn(),
  createAdminUser: vi.fn(),
  updateAdminUser: vi.fn(),
  resetAdminPassword: vi.fn(),
  listOperationLogs: vi.fn(),
}))

const chart = vi.hoisted(() => ({
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
}))

vi.mock('@/api/admin', () => adminApi)
vi.mock('echarts/core', () => ({ init: vi.fn(() => chart), use: vi.fn() }))
vi.mock('echarts/charts', () => ({ GaugeChart: {}, LineChart: {}, PieChart: {} }))
vi.mock('echarts/components', () => ({
  GridComponent: {},
  LegendComponent: {},
  TooltipComponent: {},
}))
vi.mock('echarts/renderers', () => ({ CanvasRenderer: {} }))

import AdminView from '@/views/AdminView.vue'

const EMPTY_STATS = {
  days: 7,
  range_start: '2026-11-07',
  totals: { articles: 0, sources: 0, users: 1, active_users: 1 },
  daily: [],
  categories: [],
  jobs: {},
  success_rate: 100,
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

async function mountAdmin() {
  const wrapper = mount(AdminView)
  await flushPromises()
  return wrapper
}

async function clickTab(wrapper: Awaited<ReturnType<typeof mountAdmin>>, index: number) {
  await wrapper.findAll('.el-tabs__item')[index].trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  adminApi.getAdminStats.mockResolvedValue(EMPTY_STATS)
  adminApi.listAdminSites.mockResolvedValue([])
  adminApi.listAdminUsers.mockResolvedValue({ items: [], total: 0 })
  adminApi.listOperationLogs.mockResolvedValue({ items: [], total: 0 })
})

describe('AdminView Tab 状态隔离', () => {
  it('统计加载失败只显示在统计 Tab，切到站点管理后不再出现', async () => {
    adminApi.getAdminStats.mockRejectedValue(new Error('统计服务不可用'))
    const wrapper = await mountAdmin()
    expect(wrapper.find('.notice--error').text()).toContain('统计服务不可用')

    await clickTab(wrapper, 1)
    expect(wrapper.find('.notice--error').exists()).toBe(false)
    expect(wrapper.text()).toContain('共 0 个站点')
  })

  it('统计仍在加载时切到站点管理，不显示统计的加载状态', async () => {
    const pending = deferred<typeof EMPTY_STATS>()
    adminApi.getAdminStats.mockReturnValue(pending.promise)
    const wrapper = await mountAdmin()
    expect(wrapper.text()).toContain('加载中…')

    await clickTab(wrapper, 1)
    expect(wrapper.text()).not.toContain('加载中…')
    expect(wrapper.text()).toContain('共 0 个站点')

    pending.resolve(EMPTY_STATS)
    await flushPromises()
    expect(wrapper.text()).not.toContain('加载中…')
  })

  it('站点保存失败时用户已切到账号管理，错误不得显示在账号 Tab', async () => {
    const pending = deferred<never>()
    adminApi.createAdminSite.mockReturnValue(pending.promise)
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 1)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '新增站点')!
      .trigger('click')
    const inputs = wrapper.findAll('.el-dialog input')
    await inputs[0].setValue('测试站点')
    await inputs[1].setValue('https://example.com/news')
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '保存')!
      .trigger('click')
    await flushPromises()

    await clickTab(wrapper, 2)
    pending.reject(new Error('站点保存失败'))
    await flushPromises()

    expect(wrapper.find('.notice--error').exists()).toBe(false)
    expect(wrapper.find('.el-tabs__item.is-active').text()).toBe('账号管理')
  })

  it('站点编辑以 name 为主键提交 XPath 与渲染开关', async () => {
    adminApi.listAdminSites.mockResolvedValue([
      {
        name: 'most_kjjh',
        list_url: 'https://example.com/list',
        category: 'project_application',
        region: '上海',
        timezone: 'Asia/Shanghai',
        render: false,
        enabled: true,
        item_xpath: '//li',
        title_xpath: './/a',
        url_xpath: './/a/@href',
        date_xpath: '',
        has_api: false,
      },
    ])
    adminApi.updateAdminSite.mockResolvedValue({ name: 'most_kjjh' })
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 1)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '编辑')!
      .trigger('click')
    const inputs = wrapper.findAll('.el-dialog input')
    expect((inputs[0].element as HTMLInputElement).disabled).toBe(true)
    expect((inputs[5].element as HTMLInputElement).value).toBe('//li')
    await inputs[5].setValue('//article')
    const checks = wrapper.findAll('.el-dialog input[type="checkbox"]')
    await checks[0].setValue(true)
    await wrapper.findAll('.el-dialog .el-button--primary')[0].trigger('click')
    await flushPromises()

    expect(adminApi.updateAdminSite).toHaveBeenCalledWith(
      'most_kjjh',
      expect.objectContaining({ item_xpath: '//article', render: true }),
    )
    const patch = adminApi.updateAdminSite.mock.calls[0][1] as Record<string, unknown>
    expect(patch).not.toHaveProperty('name')
  })

  it('接口型站点可编辑非接口字段，且不提交空的列表地址', async () => {
    adminApi.listAdminSites.mockResolvedValue([
      {
        name: 'shpolicy_ssme',
        list_url: '',
        category: 'funding_subsidy',
        region: '上海',
        timezone: 'Asia/Shanghai',
        render: false,
        enabled: true,
        item_xpath: '',
        title_xpath: '',
        url_xpath: '',
        date_xpath: '',
        has_api: true,
      },
    ])
    adminApi.updateAdminSite.mockResolvedValue({ name: 'shpolicy_ssme' })
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 1)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '编辑')!
      .trigger('click')
    expect(wrapper.text()).toContain('由接口配置维护')
    await wrapper.findAll('.el-dialog .el-button--primary')[0].trigger('click')
    await flushPromises()
    // 不用固定 sleep 等弹窗过渡：轮询到对话框真正卸载为止，慢环境也不会抖动
    for (let i = 0; i < 30 && wrapper.find('.el-dialog').exists(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      await flushPromises()
    }

    expect(wrapper.find('.el-dialog').exists()).toBe(false)
    expect(adminApi.updateAdminSite).toHaveBeenCalledWith(
      'shpolicy_ssme',
      expect.objectContaining({ category: 'funding_subsidy', enabled: true }),
    )
    const patch = adminApi.updateAdminSite.mock.calls[0][1] as Record<string, unknown>
    expect(patch).not.toHaveProperty('list_url')
    expect(patch).not.toHaveProperty('item_xpath')
  })

  it('站点列表的迟到响应不覆盖后发请求的结果', async () => {
    const pending = deferred<unknown[]>()
    adminApi.listAdminSites.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([])
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 1)
    await clickTab(wrapper, 2)
    await clickTab(wrapper, 1)
    expect(wrapper.text()).toContain('共 0 个站点')

    pending.resolve([
      {
        id: 99,
        name: '迟到站点',
        list_url: 'https://late.example.com',
        category: '',
        region: '',
        timezone: 'Asia/Shanghai',
        enabled: true,
        created_at: '',
        updated_at: '',
      },
    ])
    await flushPromises()
    expect(wrapper.text()).toContain('共 0 个站点')
    expect(wrapper.text()).not.toContain('迟到站点')
  })

  it('站点旧请求迟到失败不清新请求的错误与加载状态', async () => {
    const first = deferred<unknown[]>()
    const second = deferred<unknown[]>()
    adminApi.listAdminSites.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 1)
    await clickTab(wrapper, 2)
    await clickTab(wrapper, 1)
    expect(wrapper.text()).toContain('加载中…')

    first.reject(new Error('旧请求失败'))
    await flushPromises()
    expect(wrapper.text()).toContain('加载中…')
    expect(wrapper.find('.notice--error').exists()).toBe(false)

    second.resolve([])
    await flushPromises()
    expect(wrapper.text()).toContain('共 0 个站点')
    expect(wrapper.text()).not.toContain('加载中…')
  })

  it('账号列表的迟到响应不覆盖后发请求的结果', async () => {
    const pending = deferred<{ items: unknown[]; total: number }>()
    adminApi.listAdminUsers
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ items: [], total: 0 })
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 2)
    await clickTab(wrapper, 3)
    await clickTab(wrapper, 2)
    expect(wrapper.text()).toContain('共 0 个账号')

    pending.resolve({
      items: [
        {
          id: 99,
          username: 'late-user',
          display_name: '',
          department: '',
          role: 'user',
          status: 'active',
          last_login_at: null,
          created_at: '',
        },
      ],
      total: 1,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('共 0 个账号')
    expect(wrapper.text()).not.toContain('late-user')
  })

  it('账号列表按 10 条分页，下一页请求 offset=10', async () => {
    const users = Array.from({ length: 10 }, (_, index) => ({
      id: index + 1,
      username: `u${index + 1}`,
      display_name: '',
      department: '',
      role: 'user' as const,
      status: 'active' as const,
      last_login_at: null,
      created_at: '',
    }))
    adminApi.listAdminUsers
      .mockResolvedValueOnce({ items: users, total: 25 })
      .mockResolvedValueOnce({ items: users.slice(0, 5), total: 25 })
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 2)
    expect(adminApi.listAdminUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 10, offset: 0 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(wrapper.text()).toContain('第 1 / 3 页 · 共 25 个账号')

    const next = wrapper.find('.admin-pager--users .btn-next')
    expect(next.exists()).toBe(true)
    await next.trigger('click')
    await flushPromises()
    expect(adminApi.listAdminUsers).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 10, offset: 10 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(wrapper.text()).toContain('第 2 / 3 页 · 共 25 个账号')
  })

  it('日志列表的迟到响应不覆盖后发请求的结果', async () => {
    const pending = deferred<{ items: unknown[]; total: number }>()
    adminApi.listOperationLogs
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ items: [], total: 0 })
    const wrapper = await mountAdmin()

    await clickTab(wrapper, 3)
    await clickTab(wrapper, 0)
    await clickTab(wrapper, 3)
    expect(wrapper.text()).toContain('暂无日志')

    pending.resolve({
      items: [
        {
          id: 99,
          user_id: 1,
          username: 'late-user',
          action: 'auth.login',
          target: '',
          detail: '迟到日志',
          ip: '127.0.0.1',
          created_at: '2026-11-14 20:00:00',
        },
      ],
      total: 1,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('暂无日志')
    expect(wrapper.text()).not.toContain('迟到日志')
  })
})

describe('WP5 Admin 取消、重试与写操作单飞/幂等', () => {
  it('加载带 AbortSignal，卸载时中止在途请求', async () => {
    let capturedSignal: AbortSignal | undefined
    const pending = deferred<typeof EMPTY_STATS>()
    adminApi.getAdminStats.mockImplementationOnce(
      (_days?: number, options?: { signal?: AbortSignal }) => {
        capturedSignal = options?.signal
        return pending.promise
      },
    )
    const wrapper = await mountAdmin()
    expect(capturedSignal).toBeInstanceOf(AbortSignal)
    expect(capturedSignal?.aborted).toBe(false)
    wrapper.unmount()
    expect(capturedSignal?.aborted).toBe(true)
  })

  it('加载失败显示重试按钮，点击后只重发当前 Tab 请求', async () => {
    adminApi.getAdminStats.mockRejectedValueOnce(new Error('统计服务不可用'))
    const wrapper = await mountAdmin()
    expect(wrapper.text()).toContain('统计服务不可用')
    expect(wrapper.find('.admin__retry').exists()).toBe(true)
    await wrapper.find('.admin__retry').trigger('click')
    await flushPromises()
    expect(adminApi.getAdminStats).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('统计服务不可用')
    expect(adminApi.listAdminSites).not.toHaveBeenCalled()
  })

  it('新增站点不发无效幂等 Key，重复点击只发一次', async () => {
    const pending = deferred<unknown>()
    adminApi.createAdminSite.mockReturnValue(pending.promise)
    adminApi.listAdminSites.mockResolvedValue([])
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 1)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '新增站点')!
      .trigger('click')
    const inputs = wrapper.findAll('.el-dialog input')
    await inputs[0].setValue('新站点')
    await inputs[1].setValue('https://example.com/news')
    const save = wrapper.findAll('.el-dialog .el-button--primary')[0]!
    await save.trigger('click')
    await save.trigger('click')
    expect(adminApi.createAdminSite).toHaveBeenCalledTimes(1)
    expect(adminApi.createAdminSite).toHaveBeenCalledWith(
      expect.objectContaining({ name: '新站点', list_url: 'https://example.com/news' }),
    )
    expect(adminApi.createAdminSite.mock.calls[0]).toHaveLength(1)
    pending.resolve({ name: '新站点' })
    await flushPromises()
  })
})

const SAMPLE_SITE = {
  name: 'ctp_kjb',
  list_url: 'https://example.com/list',
  category: 'project_application',
  region: '上海',
  timezone: 'Asia/Shanghai',
  render: false,
  enabled: true,
  item_xpath: '//li',
  title_xpath: './/a',
  url_xpath: './/a/@href',
  date_xpath: '',
  has_api: false,
}

const SAMPLE_USER = {
  id: 5,
  username: 'bob',
  display_name: '测试用户',
  department: '信息中心',
  role: 'user',
  status: 'active',
  must_change_password: false,
  last_login_at: null,
  created_at: '',
  updated_at: '',
  is_admin: false,
}

describe('WP5 复审修复：幂等重放临时密码与对账误报', () => {
  it('创建用户幂等重放：不把空临时密码当成功，显示已重放与重置密码可操作路径', async () => {
    adminApi.listAdminUsers.mockResolvedValue({ items: [], total: 0 })
    adminApi.createAdminUser.mockResolvedValue({
      ...SAMPLE_USER,
      id: 9,
      username: 'newbie',
      temporary_password: null,
      temporary_password_redacted: true,
      replayed: true,
    })
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '新增账号')!
      .trigger('click')
    const inputs = wrapper.findAll('.el-dialog input')
    await inputs[0]!.setValue('newbie')
    await wrapper.findAll('.el-dialog .el-button--primary')[0]!.trigger('click')
    await flushPromises()
    const notice = wrapper.find('.temp-password-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('已重放')
    expect(notice.text()).toContain('临时密码只在首次')
    expect(notice.text()).toContain('重置密码')
    expect(wrapper.find('code.temp').exists()).toBe(false)
  })

  it('填写初始密码创建成功：不误报临时密码未返回/请重新生成', async () => {
    adminApi.listAdminUsers.mockResolvedValue({ items: [], total: 0 })
    adminApi.createAdminUser.mockResolvedValue({
      ...SAMPLE_USER,
      id: 10,
      username: 'withpwd',
    })
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '新增账号')!
      .trigger('click')
    const inputs = wrapper.findAll('.el-dialog input')
    await inputs[0]!.setValue('withpwd')
    await wrapper.find('.el-dialog input[type="password"]').setValue('Passw0rd!23')
    await wrapper.findAll('.el-dialog .el-button--primary')[0]!.trigger('click')
    await flushPromises()
    expect(adminApi.createAdminUser).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'withpwd', password: 'Passw0rd!23' }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
    expect(wrapper.find('.temp-password-notice').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('临时密码未返回')
    expect(wrapper.text()).not.toContain('请重新生成')
    expect(wrapper.find('code.temp').exists()).toBe(false)
  })

  it('填写初始密码且幂等重放：文案如实说明已重放并使用初始密码，不声称临时密码缺失', async () => {
    adminApi.listAdminUsers.mockResolvedValue({ items: [], total: 0 })
    adminApi.createAdminUser.mockResolvedValue({
      ...SAMPLE_USER,
      id: 11,
      username: 'withpwd-replay',
      temporary_password: null,
      temporary_password_redacted: true,
      replayed: true,
    })
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '新增账号')!
      .trigger('click')
    const inputs = wrapper.findAll('.el-dialog input')
    await inputs[0]!.setValue('withpwd-replay')
    await wrapper.find('.el-dialog input[type="password"]').setValue('Passw0rd!23')
    await wrapper.findAll('.el-dialog .el-button--primary')[0]!.trigger('click')
    await flushPromises()
    const notice = wrapper.find('.temp-password-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('已重放')
    expect(notice.text()).toContain('初始密码')
    expect(notice.text()).toContain('无需临时密码')
    expect(notice.text()).not.toContain('临时密码未返回')
    expect(notice.text()).not.toContain('缺失')
    expect(notice.text()).not.toContain('临时密码只在首次')
    expect(wrapper.find('code.temp').exists()).toBe(false)
  })

  it('重置密码幂等重放：提示重新生成，且再次点击使用新幂等 Key', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    adminApi.listAdminUsers.mockResolvedValue({ items: [SAMPLE_USER], total: 1 })
    adminApi.resetAdminPassword.mockResolvedValue({
      temporary_password: null,
      temporary_password_redacted: true,
      replayed: true,
    })
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    await wrapper.find('.user-reset').trigger('click')
    await flushPromises()
    const notice = wrapper.find('.temp-password-notice')
    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('已重放')
    expect(notice.text()).toContain('临时密码只在首次返回')
    expect(notice.text()).toContain('重置密码')
    expect(wrapper.find('code.temp').exists()).toBe(false)
    const firstKey = (adminApi.resetAdminPassword.mock.calls[0]?.[1] as { idempotencyKey?: string })
      ?.idempotencyKey
    expect(firstKey).toBeTruthy()
    // 按钮仍可用：再次重置生成新 key，可拿到新的临时密码
    expect(wrapper.find('.user-reset').attributes('disabled')).toBeUndefined()
    adminApi.resetAdminPassword.mockResolvedValueOnce({
      temporary_password: 'New@Tmp1',
      temporary_password_redacted: false,
      replayed: false,
    })
    await wrapper.find('.user-reset').trigger('click')
    await flushPromises()
    const secondKey = (
      adminApi.resetAdminPassword.mock.calls[1]?.[1] as { idempotencyKey?: string }
    )?.idempotencyKey
    expect(secondKey).toBeTruthy()
    expect(secondKey).not.toBe(firstKey)
    expect(wrapper.find('code.temp').text()).toBe('New@Tmp1')
    confirmSpy.mockRestore()
  })

  it('站点启停后刷新失败：保留真实刷新错误并提示手动确认，不误报未生效', async () => {
    adminApi.listAdminSites
      .mockResolvedValueOnce([SAMPLE_SITE])
      .mockRejectedValueOnce(new Error('站点列表刷新失败'))
    adminApi.updateAdminSite.mockResolvedValue({ ...SAMPLE_SITE, enabled: false })
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 1)
    await wrapper.find('.site-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('站点列表刷新失败')
    expect(wrapper.text()).toContain('请手动刷新站点列表确认')
    expect(wrapper.text()).not.toContain('未在服务端生效')
    expect(wrapper.text()).not.toContain('未在服务端站点列表中确认到')
  })

  it('编辑站点保存后刷新失败：不误报未确认，保留刷新错误并提示手动确认', async () => {
    adminApi.listAdminSites
      .mockResolvedValueOnce([SAMPLE_SITE])
      .mockRejectedValueOnce(new Error('保存后列表刷新失败'))
    adminApi.updateAdminSite.mockResolvedValue({ ...SAMPLE_SITE })
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 1)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '编辑')!
      .trigger('click')
    await wrapper.findAll('.el-dialog .el-button--primary')[0]!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('保存后列表刷新失败')
    expect(wrapper.text()).toContain('请手动刷新站点列表确认')
    expect(wrapper.text()).not.toContain('未在服务端站点列表中确认到')
  })

  it('账号状态更新后刷新失败：保留真实刷新错误，不误报未生效', async () => {
    adminApi.listAdminUsers
      .mockResolvedValueOnce({ items: [SAMPLE_USER], total: 1 })
      .mockRejectedValueOnce(new Error('账号列表刷新失败'))
    adminApi.updateAdminUser.mockResolvedValue({ ...SAMPLE_USER, status: 'disabled' })
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    await wrapper.find('.user-toggle').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('账号列表刷新失败')
    expect(wrapper.text()).toContain('请手动刷新账号列表确认')
    expect(wrapper.text()).not.toContain('未在服务端生效')
  })

  it('创建账号幂等键绑定请求体：同参失败重试复用旧键，改参后生成新键', async () => {
    adminApi.listAdminUsers.mockResolvedValue({ items: [], total: 0 })
    adminApi.createAdminUser.mockRejectedValueOnce(new Error('网络中断'))
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    await wrapper
      .findAll('button')
      .find((node) => node.text() === '新增账号')!
      .trigger('click')
    const inputs = wrapper.findAll('.el-dialog input')
    await inputs[0]!.setValue('alice')
    await wrapper.findAll('.el-dialog .el-button--primary')[0]!.trigger('click')
    await flushPromises()
    expect(adminApi.createAdminUser).toHaveBeenCalledTimes(1)
    const firstKey = (adminApi.createAdminUser.mock.calls[0]?.[1] as { idempotencyKey?: string })
      ?.idempotencyKey
    expect(firstKey).toBeTruthy()

    // 参数未变的失败重试复用原幂等键（服务端可按同键重放）
    adminApi.createAdminUser.mockRejectedValueOnce(new Error('仍失败'))
    await wrapper.findAll('.el-dialog .el-button--primary')[0]!.trigger('click')
    await flushPromises()
    const secondKey = (adminApi.createAdminUser.mock.calls[1]?.[1] as { idempotencyKey?: string })
      ?.idempotencyKey
    expect(secondKey).toBe(firstKey)

    // 修改用户名后是新操作，必须换新键，避免同键不同请求体 409
    adminApi.createAdminUser.mockResolvedValueOnce({ ...SAMPLE_USER, id: 12, username: 'alice2' })
    await inputs[0]!.setValue('alice2')
    await wrapper.findAll('.el-dialog .el-button--primary')[0]!.trigger('click')
    await flushPromises()
    const thirdKey = (adminApi.createAdminUser.mock.calls[2]?.[1] as { idempotencyKey?: string })
      ?.idempotencyKey
    expect(thirdKey).toBeTruthy()
    expect(thirdKey).not.toBe(firstKey)
    expect(adminApi.createAdminUser.mock.calls[2]?.[0]).toEqual(
      expect.objectContaining({ username: 'alice2' }),
    )
  })

  it('并发启停站点时，被后发刷新取代的旧刷新不写「请手动刷新」提示', async () => {
    const siteA = { ...SAMPLE_SITE, name: 'site_a' }
    const siteB = { ...SAMPLE_SITE, name: 'site_b' }
    const staleRefresh = deferred<(typeof SAMPLE_SITE)[]>()
    const freshRefresh = deferred<(typeof SAMPLE_SITE)[]>()
    adminApi.listAdminSites
      .mockResolvedValueOnce([siteA, siteB])
      .mockImplementationOnce(() => staleRefresh.promise)
      .mockImplementationOnce(() => freshRefresh.promise)
    adminApi.updateAdminSite.mockImplementation((name: string, patch: Record<string, unknown>) =>
      Promise.resolve({ ...(name === 'site_a' ? siteA : siteB), ...patch }),
    )
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 1)
    const toggles = wrapper.findAll('.site-toggle')
    expect(toggles).toHaveLength(2)
    await toggles[0]!.trigger('click')
    await toggles[1]!.trigger('click')
    await flushPromises()
    expect(adminApi.listAdminSites).toHaveBeenCalledTimes(3)
    freshRefresh.resolve([
      { ...siteA, enabled: false },
      { ...siteB, enabled: false },
    ])
    await flushPromises()
    staleRefresh.resolve([siteA, siteB])
    await flushPromises()
    expect(wrapper.text()).not.toContain('请手动刷新站点列表确认')
    expect(wrapper.find('.notice--error').exists()).toBe(false)
  })

  it('并发更新账号时，被后发刷新取代的旧刷新不写「请手动刷新」提示', async () => {
    const userA = { ...SAMPLE_USER, id: 5, username: 'user_a' }
    const userB = { ...SAMPLE_USER, id: 6, username: 'user_b' }
    const staleRefresh = deferred<{ items: (typeof SAMPLE_USER)[]; total: number }>()
    const freshRefresh = deferred<{ items: (typeof SAMPLE_USER)[]; total: number }>()
    adminApi.listAdminUsers
      .mockResolvedValueOnce({ items: [userA, userB], total: 2 })
      .mockImplementationOnce(() => staleRefresh.promise)
      .mockImplementationOnce(() => freshRefresh.promise)
    adminApi.updateAdminUser.mockImplementation((id: number, patch: Record<string, unknown>) =>
      Promise.resolve({ ...(id === 5 ? userA : userB), ...patch }),
    )
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    const toggles = wrapper.findAll('.user-toggle')
    expect(toggles).toHaveLength(2)
    await toggles[0]!.trigger('click')
    await toggles[1]!.trigger('click')
    await flushPromises()
    expect(adminApi.listAdminUsers).toHaveBeenCalledTimes(3)
    freshRefresh.resolve({
      items: [
        { ...userA, status: 'disabled' },
        { ...userB, status: 'disabled' },
      ],
      total: 2,
    })
    await flushPromises()
    staleRefresh.resolve({ items: [userA, userB], total: 2 })
    await flushPromises()
    expect(wrapper.text()).not.toContain('请手动刷新账号列表确认')
    expect(wrapper.find('.notice--error').exists()).toBe(false)
  })
})

describe('AdminView 静态审查修复：图表 resize、reduced-motion、角色回滚与临时密码', () => {
  it('图表监听容器 ResizeObserver 与窗口 resize，切走/卸载时释放', async () => {
    const originalRO = globalThis.ResizeObserver
    const instances: Array<{
      observe: ReturnType<typeof vi.fn>
      disconnect: ReturnType<typeof vi.fn>
      trigger: () => void
    }> = []
    class FakeResizeObserver {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
      constructor(callback: ResizeObserverCallback) {
        instances.push({
          observe: this.observe,
          disconnect: this.disconnect,
          trigger: () => callback([], this as unknown as ResizeObserver),
        })
      }
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
    try {
      chart.setOption.mockClear()
      chart.resize.mockClear()
      chart.dispose.mockClear()
      const chartObservers = () =>
        instances.filter((item) =>
          item.observe.mock.calls.some((call) =>
            (call[0] as HTMLElement | undefined)?.classList?.contains('chart'),
          ),
        )
      const wrapper = await mountAdmin()
      expect(chartObservers()).toHaveLength(1)
      const firstObserver = chartObservers()[0]!
      expect(firstObserver.observe).toHaveBeenCalledTimes(3)
      firstObserver.trigger()
      expect(chart.resize).toHaveBeenCalledTimes(3)
      chart.resize.mockClear()
      window.dispatchEvent(new Event('resize'))
      expect(chart.resize).toHaveBeenCalledTimes(3)

      await clickTab(wrapper, 1)
      expect(firstObserver.disconnect).toHaveBeenCalled()
      expect(chart.dispose).toHaveBeenCalled()
      // 切回统计 Tab 重新建立图表与观察
      await clickTab(wrapper, 0)
      expect(chartObservers().length).toBeGreaterThan(1)
      const latestObserver = chartObservers().at(-1)!
      wrapper.unmount()
      expect(latestObserver.disconnect).toHaveBeenCalled()
    } finally {
      globalThis.ResizeObserver = originalRO
    }
  })

  it('prefers-reduced-motion 时关闭 ECharts 动画与仪表盘数值动画', async () => {
    const originalMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({
      ...originalMatchMedia(query),
      matches: query.includes('prefers-reduced-motion'),
    })) as typeof window.matchMedia
    try {
      chart.setOption.mockClear()
      const wrapper = await mountAdmin()
      const options = chart.setOption.mock.calls.map(
        (call) => call[0] as { animation?: boolean; series?: Array<Record<string, unknown>> },
      )
      expect(options.length).toBeGreaterThanOrEqual(3)
      expect(options.every((option) => option.animation === false)).toBe(true)
      const gauge = options.find((option) => option.series?.[0]?.type === 'gauge')
      expect(gauge).toBeTruthy()
      const detail = gauge!.series![0]!.detail as { valueAnimation?: boolean }
      expect(detail.valueAnimation).toBe(false)
      wrapper.unmount()
    } finally {
      window.matchMedia = originalMatchMedia
    }
  })

  it('角色下拉 PATCH 失败后回显服务端原角色', async () => {
    adminApi.listAdminUsers.mockResolvedValue({ items: [SAMPLE_USER], total: 1 })
    const pending = deferred<typeof SAMPLE_USER>()
    adminApi.updateAdminUser.mockReturnValueOnce(pending.promise)
    const wrapper = await mountAdmin()
    await clickTab(wrapper, 2)
    const roleSelect = wrapper
      .findAllComponents({ name: 'ElSelect' })
      .find((select) => select.props('modelValue') === 'user')
    expect(roleSelect).toBeTruthy()
    roleSelect!.vm.$emit('change', 'admin')
    await wrapper.vm.$nextTick()
    // 提交期间乐观展示新角色
    expect(roleSelect!.props('modelValue')).toBe('admin')
    pending.reject(new Error('角色更新失败'))
    await flushPromises()
    expect(roleSelect!.props('modelValue')).toBe('user')
    expect(wrapper.text()).toContain('角色更新失败')
  })

  it('临时密码可手动隐藏，切走 Tab 后再回来不会继续显示', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    try {
      adminApi.listAdminUsers.mockResolvedValue({ items: [SAMPLE_USER], total: 1 })
      adminApi.resetAdminPassword.mockResolvedValue({
        temporary_password: 'NewPass2!',
        temporary_password_redacted: false,
        replayed: false,
      })
      const wrapper = await mountAdmin()
      await clickTab(wrapper, 2)
      await wrapper.find('.user-reset').trigger('click')
      await flushPromises()
      expect(wrapper.find('.temp').text()).toBe('NewPass2!')

      await wrapper.find('.temp-password-dismiss').trigger('click')
      expect(wrapper.find('.temp').exists()).toBe(false)

      await wrapper.find('.user-reset').trigger('click')
      await flushPromises()
      expect(wrapper.find('.temp').text()).toBe('NewPass2!')
      await clickTab(wrapper, 1)
      await clickTab(wrapper, 2)
      expect(wrapper.find('.temp').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('NewPass2!')
    } finally {
      confirmSpy.mockRestore()
    }
  })
})
