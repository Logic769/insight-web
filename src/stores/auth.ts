import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { readJson, readText, removeKey, writeJson, writeText } from '@/utils/storage'
import { clearSearchHistoryStorage, STORAGE_KEYS } from '@/utils/storageKeys'
import { setAuthToken } from '@/api/http'
import { HttpError } from '@/api/http'
import { safeErrorText } from '@/utils/safeMessage'
import { login as loginApi, logout as logoutApi, me as meApi, type AuthUser } from '@/api/auth'
import { resetSourceCache } from '@/api/sources'
import { resetIndustryCache } from '@/api/industries'
import { resetTagCache } from '@/api/tags'

/**
 * 登录状态管理（真实后端会话 Token）。
 *
 * 规范 2.2.1（二）模块一：
 * - 用户名密码必填、密码长度不少于 6 位 —— LoginView 表单校验
 * - 连续 5 次登录失败锁定 15 分钟 —— 后端 app/main.py LOGIN_MAX_ATTEMPTS/LOGIN_LOCK_MINUTES，
 *   前端在收到 423 时同步本地锁定展示；错误提示由后端统一返回"用户名或密码错误，还可尝试 N 次"
 * - Token 维持登录态 —— token 存 localStorage，并通过 setAuthToken 注入 Authorization: Bearer
 * - 账号不存在/密码错误/网络异常分别提示 —— 后端出于安全统一返回 401；网络异常由前端单独兜底
 */

/** 连续失败多少次后锁定（规范：5 次，与后端常量一致） */
export const MAX_LOGIN_ATTEMPTS = 5
/** 锁定时长（规范：15 分钟，与后端常量一致） */
export const LOCK_DURATION_MS = 15 * 60 * 1000

interface LockState {
  failed: number
  /** 解锁时间戳（毫秒）；0 或已过期都算未锁 */
  lockedUntil: number
}

/** 锁定状态按账号隔离：一个账号被锁不能挡住其他账号登录 */
interface LockBook {
  /** 最近一次尝试登录的账号，供 isLocked / lockRemainingSeconds / remainingAttempts 读取 */
  active: string
  accounts: Record<string, LockState>
}

const EMPTY_LOCK: LockState = { failed: 0, lockedUntil: 0 }

function normalizeLock(value: unknown): LockState {
  if (typeof value !== 'object' || value === null) return { ...EMPTY_LOCK }
  const raw = value as Partial<LockState>
  return {
    failed: typeof raw.failed === 'number' && raw.failed > 0 ? raw.failed : 0,
    lockedUntil: typeof raw.lockedUntil === 'number' && raw.lockedUntil > 0 ? raw.lockedUntil : 0,
  }
}

function readLockBook(): LockBook {
  const raw = readJson<unknown>(STORAGE_KEYS.AUTH_LOCK, null)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { active: '', accounts: {} }
  }
  const record = raw as Partial<LockBook> & Partial<LockState>
  // 兼容旧版单账号结构 {failed, lockedUntil}：无法确定归属账号，直接丢弃（锁定由后端兜底）
  if (typeof record.accounts !== 'object' || record.accounts === null) {
    return { active: '', accounts: {} }
  }
  const accounts: Record<string, LockState> = {}
  for (const [name, value] of Object.entries(record.accounts)) {
    accounts[name] = normalizeLock(value)
  }
  return { active: typeof record.active === 'string' ? record.active : '', accounts }
}

/** 从 423 错误里解析锁定截止时间：优先用服务端给的时刻，其次按文案里的分钟数，最后回退 15 分钟 */
function lockedUntilFromError(error: HttpError): number {
  const message = error.message
  const iso = message.match(
    /(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/,
  )
  if (iso) {
    const parsed = Date.parse(iso[1].replace(' ', 'T'))
    if (Number.isFinite(parsed) && parsed > Date.now()) return parsed
  }
  const minutes = message.match(/锁定\s*(\d+)\s*分钟/)
  const duration = minutes ? Number(minutes[1]) * 60_000 : LOCK_DURATION_MS
  return Date.now() + duration
}

function readStoredUser(): AuthUser | null {
  const raw = readJson<unknown>(STORAGE_KEYS.AUTH_USER, null)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const user = raw as Partial<AuthUser>
  if (typeof user.username !== 'string' || user.username === '') return null
  return user as AuthUser
}

export type LoginFailureReason = 'empty' | 'not-found' | 'wrong-password' | 'locked' | 'network'

export interface LoginResult {
  ok: boolean
  message: string
  reason?: LoginFailureReason
  /** 锁定时剩余秒数，供界面倒计时 */
  remainingSeconds?: number
  /** 请求关联 ID（失败时供登录页展示请求编号，不含敏感数据） */
  traceId?: string
}

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string>(readText(STORAGE_KEYS.AUTH_TOKEN))
  const user = ref<AuthUser | null>(readStoredUser())
  const lockBook = ref<LockBook>(readLockBook())

  // 页面刷新后把持久化 Token 重新注入请求头。
  // token 与 user 必须同时存在：只剩 token（上次写 user 失败）时不注入，避免半截会话。
  if (token.value && user.value) {
    setAuthToken(token.value)
  } else if (token.value && !user.value) {
    token.value = ''
    removeKey(STORAGE_KEYS.AUTH_TOKEN)
  }

  const username = computed(() => user.value?.username ?? '')
  const displayName = computed(() => user.value?.display_name || user.value?.username || '')
  const role = computed(() => user.value?.role ?? '')
  const isAdmin = computed(() => user.value?.role === 'admin')
  const isLoggedIn = computed(() => Boolean(token.value && user.value))
  /** 管理员建号/重置密码后的临时密码账号：后端只放行 /v1/auth/me、/v1/auth/password、/v1/auth/logout */
  const mustChangePassword = computed(() => Boolean(user.value?.must_change_password))

  /** 定时器驱动的"当前时间"，让锁定倒计时可以每秒重算 */
  const clock = ref(Date.now())
  let ticker: ReturnType<typeof setInterval> | null = null

  function stopTicker(): void {
    if (ticker !== null) {
      clearInterval(ticker)
      ticker = null
    }
  }

  function anyLocked(): boolean {
    const now = clock.value
    return Object.values(lockBook.value.accounts).some(
      (item) => item.lockedUntil > 0 && now < item.lockedUntil,
    )
  }

  function startTicker(): void {
    if (ticker !== null) return
    ticker = setInterval(() => {
      clock.value = Date.now()
      if (!anyLocked()) {
        stopTicker()
      }
    }, 1000)
  }

  function lockOf(name: string): LockState {
    return lockBook.value.accounts[name] ?? EMPTY_LOCK
  }

  function isAccountLocked(name: string): boolean {
    void clock.value
    const until = lockOf(name.trim()).lockedUntil
    return until > 0 && clock.value < until
  }

  function lockRemainingFor(name: string): number {
    void clock.value
    const until = lockOf(name.trim()).lockedUntil
    if (until <= 0) return 0
    return Math.max(0, Math.ceil((until - clock.value) / 1000))
  }

  const isLocked = computed(() => isAccountLocked(lockBook.value.active))
  const lockRemainingSeconds = computed(() => lockRemainingFor(lockBook.value.active))
  const remainingAttempts = computed(() =>
    Math.max(0, MAX_LOGIN_ATTEMPTS - lockOf(lockBook.value.active).failed),
  )

  function persistBook(next: LockBook): void {
    lockBook.value = next
    writeJson(STORAGE_KEYS.AUTH_LOCK, next)
  }

  function persistLock(name: string, state: LockState): void {
    persistBook({
      active: name,
      accounts: { ...lockBook.value.accounts, [name]: state },
    })
  }

  function setActiveAccount(name: string): void {
    if (lockBook.value.active === name) return
    persistBook({ active: name, accounts: lockBook.value.accounts })
  }

  function resetLock(): void {
    const active = lockBook.value.active
    const accounts = { ...lockBook.value.accounts }
    delete accounts[active]
    persistBook({ active, accounts })
  }

  function persistSession(nextToken: string, nextUser: AuthUser): void {
    token.value = nextToken
    user.value = nextUser
    const userSaved = writeJson(STORAGE_KEYS.AUTH_USER, nextUser)
    const tokenSaved = writeText(STORAGE_KEYS.AUTH_TOKEN, nextToken)
    if (!userSaved || !tokenSaved) {
      // 只写进去一半的会话刷新后会变成「有 token 没用户」或反过来，宁可都清掉
      removeKey(STORAGE_KEYS.AUTH_TOKEN)
      removeKey(STORAGE_KEYS.AUTH_USER)
    }
    setAuthToken(nextToken)
  }

  /** 清掉本地会话；不发请求（logout() 负责通知后端） */
  function clearSession(): void {
    token.value = ''
    user.value = null
    setAuthToken('')
    // 词表/来源统计缓存按登录态命名空间隔离：登出/切换用户时立即失效
    resetSourceCache()
    resetIndustryCache()
    resetTagCache()
    removeKey(STORAGE_KEYS.AUTH_TOKEN)
    removeKey(STORAGE_KEYS.AUTH_USER)
    // 搜索历史属于用户作用域数据：退出 / 401 会话失效 / 切换账号时必须一并清理
    clearSearchHistoryStorage()
  }

  async function login(name: string, password: string): Promise<LoginResult> {
    const trimmed = name.trim()

    if (!trimmed || !password) {
      return { ok: false, message: '请输入用户名和密码', reason: 'empty' }
    }

    setActiveAccount(trimmed)

    if (isAccountLocked(trimmed)) {
      const seconds = lockRemainingFor(trimmed)
      const minutes = Math.ceil(seconds / 60)
      return {
        ok: false,
        message: `连续 ${MAX_LOGIN_ATTEMPTS} 次登录失败，账号已临时锁定，请 ${minutes} 分钟后再试`,
        reason: 'locked',
        remainingSeconds: seconds,
      }
    }

    if (lockOf(trimmed).lockedUntil > 0) resetLock()

    try {
      const session = await loginApi(trimmed, password)
      // 新会话不复用上一位用户的设备级搜索历史（含未走 logout 的异常残留）
      clearSearchHistoryStorage()
      persistSession(session.token, session.user)
      resetLock()
      return { ok: true, message: '' }
    } catch (error) {
      if (error instanceof HttpError && error.status === 423) {
        // 不盲目从当前时刻重锁 15 分钟：优先用服务端给出的解锁时刻，并保留更晚的那个
        const fromError = lockedUntilFromError(error)
        const existing = lockOf(trimmed).lockedUntil
        const lockedUntil = Math.max(fromError, existing > Date.now() ? existing : 0)
        persistLock(trimmed, { failed: MAX_LOGIN_ATTEMPTS, lockedUntil })
        clock.value = Date.now()
        startTicker()
        const minutes = Math.max(1, Math.ceil((lockedUntil - clock.value) / 60_000))
        return {
          ok: false,
          message: `连续 ${MAX_LOGIN_ATTEMPTS} 次登录失败，账号已锁定 ${minutes} 分钟`,
          reason: 'locked',
          remainingSeconds: Math.ceil((lockedUntil - clock.value) / 1000),
          traceId: error.traceId,
        }
      }

      if (error instanceof HttpError && error.status === 401) {
        const message = error.message.replace(/（登录状态已失效，请重新登录）$/, '')
        const matched = message.match(/还可尝试\s*(\d+)\s*次/)
        const failed = matched
          ? MAX_LOGIN_ATTEMPTS - Number(matched[1])
          : lockOf(trimmed).failed + 1
        persistLock(trimmed, {
          failed: Math.max(0, Math.min(MAX_LOGIN_ATTEMPTS, failed)),
          lockedUntil: 0,
        })
        return { ok: false, message, reason: 'wrong-password', traceId: error.traceId }
      }

      return {
        ok: false,
        message:
          error instanceof Error
            ? `网络异常：${safeErrorText(error, '请检查网络后重试')}`
            : '网络异常，请检查网络后重试',
        reason: 'network',
        traceId: error instanceof HttpError ? error.traceId : undefined,
      }
    }
  }

  /** 用当前 Token 刷新用户资料；失败返回 null（不主动登出，交给 401 广播处理） */
  async function refreshProfile(): Promise<AuthUser | null> {
    const requestToken = token.value
    if (!requestToken) return null
    try {
      const latest = await meApi()
      // 请求期间可能已退出或换了账号：迟到的响应不能覆盖新用户的身份与角色
      if (token.value !== requestToken) return null
      user.value = latest
      writeJson(STORAGE_KEYS.AUTH_USER, latest)
      return latest
    } catch {
      return null
    }
  }

  function applyUser(next: AuthUser): void {
    user.value = next
    writeJson(STORAGE_KEYS.AUTH_USER, next)
  }

  async function logout(): Promise<void> {
    try {
      if (token.value) await logoutApi()
    } catch {
      // 后端不可达也要清本地会话，否则用户被永久困在登录态
    } finally {
      clearSession()
      stopTicker()
    }
  }

  if (anyLocked()) startTicker()

  return {
    token,
    user,
    username,
    displayName,
    role,
    isAdmin,
    isLoggedIn,
    mustChangePassword,
    isLocked,
    lockRemainingSeconds,
    remainingAttempts,
    isAccountLocked,
    lockRemainingFor,
    login,
    logout,
    refreshProfile,
    applyUser,
    clearSession,
    resetLock,
  }
})
