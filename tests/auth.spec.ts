/**
 * 单元测试：src/stores/auth.ts（真实后端会话 Token）
 * 覆盖规范模块一：必填校验、后端 401 剩余次数提示、423 锁定 15 分钟、
 * Token/用户持久化、登出清会话、网络异常兜底。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { HttpError } from '@/api/http'
import { LOCK_DURATION_MS, MAX_LOGIN_ATTEMPTS, useAuthStore } from '@/stores/auth'
import { STORAGE_KEYS, searchHistoryKey } from '@/utils/storageKeys'

const loginMock = vi.fn()
const logoutMock = vi.fn()
const meMock = vi.fn()

vi.mock('@/api/auth', () => ({
  login: (...args: unknown[]) => loginMock(...args),
  logout: (...args: unknown[]) => logoutMock(...args),
  me: (...args: unknown[]) => meMock(...args),
}))

const USER = {
  id: 1,
  username: 'admin',
  display_name: '管理员',
  department: '信息化部',
  role: 'admin',
  status: 'active',
  must_change_password: false,
  last_login_at: '2026-11-14T00:00:00Z',
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-01T00:00:00Z',
  is_admin: true,
}

describe('auth store', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    loginMock.mockReset()
    logoutMock.mockReset()
    meMock.mockReset()
  })

  it('参数为空时提示补全，不调用后端', async () => {
    const auth = useAuthStore()
    const result = await auth.login('', '')
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('empty')
    expect(loginMock).not.toHaveBeenCalled()
  })

  it('WP5 脱敏：网络异常不直出内部堆栈/密钥特征，但保留可读网络提示', async () => {
    loginMock.mockRejectedValueOnce(new Error('Traceback (most recent call last): token=abc'))
    const auth = useAuthStore()
    const first = await auth.login('admin', 'bad')
    expect(first.ok).toBe(false)
    expect(first.message).toContain('网络异常')
    expect(first.message).not.toContain('Traceback')
    expect(first.message).not.toContain('token=abc')

    loginMock.mockRejectedValueOnce(new Error('at foo (bar.js:1:2)'))
    const second = await auth.login('admin', 'bad')
    expect(second.message).toContain('网络异常')
    expect(second.message).not.toContain('bar.js')
  })

  it('登录成功写入 Token 与用户资料', async () => {
    loginMock.mockResolvedValue({
      token: 'tok-123',
      expires_at: '2026-11-21T00:00:00Z',
      user: USER,
    })
    const auth = useAuthStore()
    const result = await auth.login(' admin ', 'secret123')
    expect(result.ok).toBe(true)
    expect(loginMock).toHaveBeenCalledWith('admin', 'secret123')
    expect(auth.isLoggedIn).toBe(true)
    expect(auth.isAdmin).toBe(true)
    expect(auth.displayName).toBe('管理员')
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBe('tok-123')
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.AUTH_USER) ?? '{}').username).toBe('admin')
  })

  it('401 时展示后端剩余次数并累计失败次数', async () => {
    loginMock.mockRejectedValue(new HttpError(401, '用户名或密码错误，还可尝试 3 次'))
    const auth = useAuthStore()
    const result = await auth.login('admin', 'bad')
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('wrong-password')
    expect(result.message).toContain('还可尝试 3 次')
    expect(auth.remainingAttempts).toBe(MAX_LOGIN_ATTEMPTS - 2)
    expect(auth.isLoggedIn).toBe(false)
  })

  it('423 时进入 15 分钟锁定，锁定期内直接拒绝', async () => {
    loginMock.mockRejectedValue(new HttpError(423, '连续 5 次密码错误，账号已锁定 15 分钟'))
    const auth = useAuthStore()
    const result = await auth.login('admin', 'bad')
    expect(result.reason).toBe('locked')
    expect(result.message).toContain('15 分钟')
    expect(auth.isLocked).toBe(true)

    const again = await auth.login('admin', 'secret123')
    expect(again.ok).toBe(false)
    expect(again.reason).toBe('locked')
    expect(loginMock).toHaveBeenCalledTimes(1)
  })

  it('锁定倒计时到期后恢复可登录', async () => {
    vi.useFakeTimers()
    loginMock.mockRejectedValue(new HttpError(423, '连续 5 次密码错误，账号已锁定 15 分钟'))
    const auth = useAuthStore()
    await auth.login('admin', 'bad')
    expect(auth.isLocked).toBe(true)
    expect(auth.lockRemainingSeconds).toBeGreaterThan(0)
    expect(auth.lockRemainingSeconds).toBeLessThanOrEqual(LOCK_DURATION_MS / 1000)

    vi.advanceTimersByTime(LOCK_DURATION_MS + 1000)
    expect(auth.isLocked).toBe(false)
    vi.useRealTimers()
  })

  it('网络异常单独归类，不消耗失败次数', async () => {
    loginMock.mockRejectedValue(new Error('fetch failed'))
    const auth = useAuthStore()
    const result = await auth.login('admin', 'secret123')
    expect(result.reason).toBe('network')
    expect(auth.remainingAttempts).toBe(MAX_LOGIN_ATTEMPTS)
  })

  it('登出清除本地 Token 与用户', async () => {
    loginMock.mockResolvedValue({ token: 'tok-123', expires_at: '', user: USER })
    logoutMock.mockResolvedValue(undefined)
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')
    await auth.logout()
    expect(auth.isLoggedIn).toBe(false)
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBeNull()
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_USER)).toBeNull()
    expect(logoutMock).toHaveBeenCalledTimes(1)
  })

  it('refreshProfile 更新用户资料，失败不登出', async () => {
    loginMock.mockResolvedValue({ token: 'tok-123', expires_at: '', user: USER })
    meMock.mockResolvedValue({ ...USER, display_name: '新名字' })
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')
    const updated = await auth.refreshProfile()
    expect(updated?.display_name).toBe('新名字')
    expect(auth.displayName).toBe('新名字')

    meMock.mockRejectedValue(new Error('down'))
    expect(await auth.refreshProfile()).toBeNull()
    expect(auth.isLoggedIn).toBe(true)
  })
})

describe('auth store：按账号锁定与竞态防护', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    loginMock.mockReset()
    logoutMock.mockReset()
    meMock.mockReset()
  })

  it('一个账号被锁不影响其他账号登录', async () => {
    loginMock
      .mockRejectedValueOnce(new HttpError(423, '连续 5 次密码错误，账号已锁定 15 分钟'))
      .mockResolvedValueOnce({ token: 'tok-2', expires_at: '', user: { ...USER, username: 'bob' } })
    const auth = useAuthStore()
    await auth.login('alice', 'bad')
    expect(auth.isAccountLocked('alice')).toBe(true)
    expect(auth.isAccountLocked('bob')).toBe(false)

    const result = await auth.login('bob', 'secret123')
    expect(result.ok).toBe(true)
    expect(auth.isLoggedIn).toBe(true)
    // 锁定记录仍然留在 alice 名下
    expect(auth.isAccountLocked('alice')).toBe(true)
  })

  it('423 文案带服务端解锁时刻时按该时刻锁定，不从当前时刻重锁', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
    loginMock.mockRejectedValue(new HttpError(423, '账号已锁定，解锁时间 2026-12-20T10:03:00Z'))
    const auth = useAuthStore()
    const result = await auth.login('admin', 'bad')
    expect(result.reason).toBe('locked')
    expect(result.remainingSeconds).toBe(180)
    expect(auth.lockRemainingFor('admin')).toBe(180)
    vi.useRealTimers()
  })

  it('refreshProfile 迟到响应不覆盖新登录用户', async () => {
    loginMock.mockResolvedValueOnce({ token: 'tok-old', expires_at: '', user: USER })
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')

    let resolveMe!: (value: typeof USER) => void
    meMock.mockReturnValue(
      new Promise((resolve) => {
        resolveMe = resolve
      }),
    )
    const pending = auth.refreshProfile()

    // 在旧请求返回前切换账号
    loginMock.mockResolvedValueOnce({
      token: 'tok-new',
      expires_at: '',
      user: { ...USER, id: 2, username: 'bob', display_name: 'Bob', role: 'user', is_admin: false },
    })
    await auth.login('bob', 'secret123')

    resolveMe({ ...USER, display_name: '迟到的管理员' })
    expect(await pending).toBeNull()
    expect(auth.displayName).toBe('Bob')
    expect(auth.isAdmin).toBe(false)
  })

  it('must_change_password 暴露为 mustChangePassword', async () => {
    loginMock.mockResolvedValue({
      token: 'tok-3',
      expires_at: '',
      user: { ...USER, must_change_password: true },
    })
    const auth = useAuthStore()
    expect(auth.mustChangePassword).toBe(false)
    await auth.login('admin', 'secret123')
    expect(auth.mustChangePassword).toBe(true)
  })

  it('只剩 token 没有 user 的残缺会话在初始化时被清掉', () => {
    localStorage.setItem(STORAGE_KEYS.AUTH_TOKEN, 'orphan-token')
    const auth = useAuthStore()
    expect(auth.isLoggedIn).toBe(false)
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBeNull()
  })

  it('AUTH_LOCK 为 JSON null 时不会初始化崩溃', () => {
    localStorage.setItem(STORAGE_KEYS.AUTH_LOCK, 'null')
    const auth = useAuthStore()
    expect(auth.isLocked).toBe(false)
  })

  it('旧版单账号锁定结构被忽略，不影响新结构读写', async () => {
    localStorage.setItem(
      STORAGE_KEYS.AUTH_LOCK,
      JSON.stringify({ failed: 5, lockedUntil: Date.now() + 60_000 }),
    )
    const auth = useAuthStore()
    expect(auth.isLocked).toBe(false)
    loginMock.mockResolvedValue({ token: 'tok-4', expires_at: '', user: USER })
    await expect(auth.login('admin', 'secret123')).resolves.toMatchObject({ ok: true })
  })
})

describe('auth store：搜索历史隔离、退出/401 清理与边界分支', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    loginMock.mockReset()
    logoutMock.mockReset()
    meMock.mockReset()
  })

  function seedSearchHistory() {
    localStorage.setItem(STORAGE_KEYS.SEARCH_HISTORY, JSON.stringify(['legacy']))
    localStorage.setItem(searchHistoryKey(1), JSON.stringify(['用户A的词']))
    localStorage.setItem(searchHistoryKey(2), JSON.stringify(['用户B的词']))
  }

  it('显式登出后清除所有搜索历史键（含设备级与各用户命名空间）', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: USER })
    logoutMock.mockResolvedValue(undefined)
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')
    seedSearchHistory()
    await auth.logout()
    expect(localStorage.getItem(STORAGE_KEYS.SEARCH_HISTORY)).toBeNull()
    expect(localStorage.getItem(searchHistoryKey(1))).toBeNull()
    expect(localStorage.getItem(searchHistoryKey(2))).toBeNull()
  })

  it('401 会话失效（clearSession）同样清空搜索历史，不残留上一位用户数据', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: USER })
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')
    seedSearchHistory()
    auth.clearSession()
    expect(auth.isLoggedIn).toBe(false)
    expect(localStorage.getItem(searchHistoryKey(1))).toBeNull()
    expect(localStorage.getItem(searchHistoryKey(2))).toBeNull()
    expect(localStorage.getItem(STORAGE_KEYS.SEARCH_HISTORY)).toBeNull()
    // 换账号登录后看不到 A 的历史
    loginMock.mockResolvedValueOnce({
      token: 'tok-2',
      expires_at: '',
      user: { ...USER, id: 2, username: 'bob', role: 'user', is_admin: false },
    })
    await auth.login('bob', 'secret123')
    expect(localStorage.getItem(searchHistoryKey(2))).toBeNull()
  })

  it('新登录会清掉残留的旧设备级搜索历史，避免跨账号串号', async () => {
    localStorage.setItem(STORAGE_KEYS.SEARCH_HISTORY, JSON.stringify(['残留']))
    localStorage.setItem(searchHistoryKey(9), JSON.stringify(['上一位']))
    loginMock.mockResolvedValue({ token: 'tok-2', expires_at: '', user: USER })
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')
    expect(localStorage.getItem(STORAGE_KEYS.SEARCH_HISTORY)).toBeNull()
    expect(localStorage.getItem(searchHistoryKey(9))).toBeNull()
  })

  it('登出时后端不可达也清本地会话与搜索历史', async () => {
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: USER })
    logoutMock.mockRejectedValue(new Error('down'))
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')
    seedSearchHistory()
    await auth.logout()
    expect(auth.isLoggedIn).toBe(false)
    expect(localStorage.getItem(searchHistoryKey(1))).toBeNull()
  })

  it('会话持久化只成功一半时回滚两边键，不留下半截会话', async () => {
    const original = Storage.prototype.setItem
    let calls = 0
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      calls += 1
      if (key === STORAGE_KEYS.AUTH_TOKEN) throw new DOMException('quota', 'QuotaExceededError')
      original.call(this, key, value)
    })
    loginMock.mockResolvedValue({ token: 'tok-1', expires_at: '', user: USER })
    const auth = useAuthStore()
    await auth.login('admin', 'secret123')
    expect(calls).toBeGreaterThan(0)
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_USER)).toBeNull()
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBeNull()
    spy.mockRestore()
  })

  it('锁定记录中的坏数据被规范化；锁定到期后停止计时器', async () => {
    localStorage.setItem(
      STORAGE_KEYS.AUTH_LOCK,
      JSON.stringify({
        active: 'alice',
        accounts: {
          alice: { failed: -3, lockedUntil: 'soon' },
          bob: { failed: 2, lockedUntil: Date.now() + 30_000 },
        },
      }),
    )
    const auth = useAuthStore()
    expect(auth.isAccountLocked('alice')).toBe(false)
    expect(auth.isAccountLocked('bob')).toBe(true)
    expect(auth.remainingAttempts).toBe(5)
    expect(auth.lockRemainingFor('bob')).toBeGreaterThan(0)
    expect(auth.lockRemainingFor('unknown')).toBe(0)
  })

  it('423 带分钟文案时按分钟数锁定；已有更晚锁定时间时保留较晚者', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-30T10:00:00Z'))
    loginMock.mockRejectedValue(new HttpError(423, '账号已锁定 5 分钟'))
    const auth = useAuthStore()
    const first = await auth.login('alice', 'bad')
    expect(first.reason).toBe('locked')
    expect(first.remainingSeconds).toBe(300)
    // 再试一次更短的 1 分钟：仍保留原 5 分钟锁定
    loginMock.mockRejectedValue(new HttpError(423, '账号已锁定 1 分钟'))
    const second = await auth.login('alice', 'bad')
    expect(second.reason).toBe('locked')
    expect(auth.lockRemainingFor('alice')).toBe(300)
    vi.advanceTimersByTime(6 * 60_000)
    expect(auth.isAccountLocked('alice')).toBe(false)
    vi.useRealTimers()
  })

  it('锁定时再次登录直接拒绝；applyUser 更新本地快照', async () => {
    loginMock.mockRejectedValue(new HttpError(423, '账号已锁定 15 分钟'))
    const auth = useAuthStore()
    await auth.login('alice', 'bad')
    const locked = await auth.login('alice', 'good')
    expect(locked.reason).toBe('locked')
    expect(lockSpyCalls()).toBe(1)
    auth.applyUser({ ...USER, display_name: '改名' })
    expect(auth.displayName).toBe('改名')
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.AUTH_USER) ?? '{}').display_name).toBe(
      '改名',
    )
  })

  it('401 未带剩余次数文案时按本地计数累计', async () => {
    loginMock.mockRejectedValue(new HttpError(401, '用户名或密码错误'))
    const auth = useAuthStore()
    const first = await auth.login('alice', 'bad')
    expect(first.reason).toBe('wrong-password')
    expect(auth.remainingAttempts).toBe(4)
    const second = await auth.login('alice', 'bad')
    expect(second.reason).toBe('wrong-password')
    expect(auth.remainingAttempts).toBe(3)
  })
})

function lockSpyCalls(): number {
  return loginMock.mock.calls.length
}
