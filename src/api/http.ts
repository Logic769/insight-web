/**
 * HTTP 客户端封装（Axios）。
 *
 * 规范 2.2.1（四）3 要求请求拦截（自动添加 Token）、响应拦截（统一错误处理与跳转）、
 * 请求取消、失败自动重试 2 次、接口请求 loading 自动显示。这里逐条落实。
 *
 * 后端 /v1/* 统一返回 {code, msg, data, meta}。本文件是唯一解包点：
 * api/*.ts 仍然拿到 {data, meta} 形状，调用点不用感知信封。
 *
 * 错误解析同时兼容：
 * - 当前 wire 信封：{code:<业务码>, msg, data:null, details?, error?:{...}}
 * - 旧路由内层错误：{error:{code:<字符串|数字>, message, details?, retryable?}}
 * - FastAPI {detail:...} 以及非 JSON 错误体
 * 任何解析失败都保留 HTTP status 和至少一条可读消息，不丢 details / Retry-After。
 */

import axios, { type AxiosError, type AxiosRequestConfig, type AxiosResponse } from 'axios'

export interface ApiError {
  status: number
  message: string
  /** 请求关联 ID（X-Request-ID）：客户端生成或服务端回显，用于脱敏排障 */
  traceId?: string
  /** 业务码（与 news-insight/app/wire.py 对齐）；未知时为 0 */
  code?: number
  /** 机器可读字符串码（error.code，如 checklist_not_found） */
  machineCode?: string
  /** 422 字段校验等结构化详情 */
  details?: unknown
  /** 服务端要求的等待秒数（Retry-After 头优先，其次响应体字段） */
  retryAfterSeconds?: number
  retryable?: boolean
}

/** WP9 错误恢复分类（Web/Android 共用，由共享契约 fixture 驱动） */
export type RecoveryClass =
  | 'reauth'
  | 'permission'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'retry_wait'
  | 'retry_later'
  | 'none'

export interface RecoveryInput {
  status: number
  code?: number
  machineCode?: string
  retryable?: boolean
  retryAfterSeconds?: number
}

/** 按契约 §6.6 把错误映射为统一的 recovery_class（只看状态/机器码/retryable/等待时间，不看后端文案）。 */
export function classifyRecovery(input: RecoveryInput): RecoveryClass {
  const status = input.status
  const machine = (input.machineCode ?? '').toLowerCase()
  const code = typeof input.code === 'number' && input.code > 0 ? input.code : undefined
  if (status >= 200 && status < 300 && !code && !machine) return 'none'
  if (machine === 'unauthorized') return 'reauth'
  if (machine === 'permission') return 'permission'
  if (machine.endsWith('_not_found')) return 'not_found'
  if (
    [
      'checklist_locked',
      'checklist_not_applicable',
      'job_not_resumable',
      'idempotency_key_conflict',
    ].includes(machine)
  ) {
    return 'conflict'
  }
  if (['validation_error', 'batch_too_large', 'invalid_article_id'].includes(machine)) {
    return 'validation'
  }
  // 旧 envelope 或 HTTP 200 业务失败：按顶层五位数业务码前缀归类（如 40402/40904/42203）
  const bizPrefix = code !== undefined ? Math.floor(code / 100) : 0
  if (bizPrefix === 401) return 'reauth'
  if (bizPrefix === 403) return 'permission'
  if (bizPrefix === 404) return 'not_found'
  if (bizPrefix === 409) return 'conflict'
  if (bizPrefix === 400 || bizPrefix === 405 || bizPrefix === 413 || bizPrefix === 422) {
    return 'validation'
  }
  if (status === 401) return 'reauth'
  if (status === 403) return 'permission'
  if (status === 404) return 'not_found'
  if (status === 409) return 'conflict'
  if (status === 400 || status === 405 || status === 413 || status === 422) return 'validation'
  const waitStatus =
    status === 429 ||
    status === 503 ||
    status === 504 ||
    bizPrefix === 429 ||
    bizPrefix === 503 ||
    bizPrefix === 504
  if (
    waitStatus &&
    input.retryable === true &&
    typeof input.retryAfterSeconds === 'number' &&
    Number.isFinite(input.retryAfterSeconds) &&
    input.retryAfterSeconds >= 0
  ) {
    return 'retry_wait'
  }
  return 'retry_later'
}

/** 统一用户安全动作提示（页面只展示这类映射或服务端 user-safe message，不透出内部 detail）。 */
export const RECOVERY_ACTION_TEXT: Record<RecoveryClass, string> = {
  reauth: '会话已过期，请重新登录',
  permission: '当前账号无权限，请联系管理员',
  not_found: '内容不存在或已下线，请返回列表',
  conflict: '状态已变化或操作冲突，请刷新后重试',
  validation: '请求参数有误，请修正后重试',
  retry_wait: '服务繁忙或暂时暂停，请稍后重试',
  retry_later: '暂时失败，请稍后重试',
  none: '',
}

export function recoveryActionText(error: unknown): string {
  if (error instanceof HttpError) return RECOVERY_ACTION_TEXT[error.recoveryClass]
  if (typeof error === 'object' && error !== null) {
    const candidate = error as Partial<RecoveryInput> & { message?: string }
    if (typeof candidate.status === 'number') {
      return RECOVERY_ACTION_TEXT[classifyRecovery(candidate as RecoveryInput)]
    }
  }
  return RECOVERY_ACTION_TEXT.retry_later
}

export interface HttpErrorInit {
  code?: number
  machineCode?: string
  details?: unknown
  retryAfterSeconds?: number
  retryAfterAt?: string
  retryable?: boolean
  traceId?: string
}

export class HttpError extends Error implements ApiError {
  readonly status: number
  readonly traceId: string
  readonly code: number
  readonly machineCode: string
  readonly details: unknown
  readonly retryAfterSeconds?: number
  readonly retryAfterAt?: string
  readonly retryable: boolean
  readonly recoveryClass: RecoveryClass

  constructor(status: number, message: string, init: HttpErrorInit = {}) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.traceId = init.traceId ?? ''
    this.code = init.code ?? 0
    this.machineCode = init.machineCode ?? ''
    this.details = init.details
    this.retryAfterSeconds = init.retryAfterSeconds
    this.retryAfterAt = init.retryAfterAt
    this.retryable = init.retryable ?? false
    this.recoveryClass = classifyRecovery({
      status,
      code: this.code,
      machineCode: this.machineCode,
      retryable: this.retryable,
      retryAfterSeconds: this.retryAfterSeconds,
    })
  }
}

/** 判断错误是否只是请求被取消（卸载/切换导致，不应当作失败提示） */
export function isCanceledError(error: unknown): boolean {
  if (error instanceof HttpError) {
    return (
      error.status === 0 && (error.machineCode === 'canceled' || error.message === '请求已取消')
    )
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    ((error as { name?: string }).name === 'AbortError' ||
      (error as { code?: string }).code === 'ERR_CANCELED')
  )
}

/** 规范 2.2.1（五）：所有接口需处理超时（默认 10 秒） */
export const DEFAULT_TIMEOUT = 10_000
/** 规范：失败自动重试 2 次 */
export const DEFAULT_RETRIES = 2
/** 指数退避基数与上限 */
export const DEFAULT_RETRY_BASE_MS = 500
export const DEFAULT_RETRY_MAX_MS = 30_000
/** Retry-After 超过该上限时不再自动等待/重试，直接把错误（含等待秒数）交给界面 */
export const MAX_RETRY_AFTER_MS = 30_000

/** 请求关联 ID 生成：优先随机 UUID，退化到时间戳+计数器（不包含用户信息/正文）。 */
let requestIdCounter = 0
export function createRequestId(): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID()
  }
  requestIdCounter += 1
  return `req-${Date.now().toString(36)}-${requestIdCounter.toString(36)}`
}

/** 只重试这些状态码：4xx 是请求本身有问题，重试没有意义 */
const RETRYABLE_STATUS = new Set([408, 425, 500, 502, 503, 504])

/** 由 stores/auth.ts 在登录/登出时写入，避免 http 层依赖 store 造成循环引用 */
let authToken = ''

export function setAuthToken(token: string): void {
  authToken = token
}

export function currentAuthToken(): string {
  return authToken
}

/**
 * 全局 loading 计数。
 * 规范要求"接口请求 loading 自动显示"：并发的多个请求只应该让页面转一次，
 * 所以用计数而不是布尔值，归零才算加载结束。
 */
let pendingCount = 0
type PendingListener = (pending: number) => void
const pendingListeners = new Set<PendingListener>()

function notifyPending(): void {
  for (const listener of pendingListeners) listener(pendingCount)
}

export function onPendingChange(listener: PendingListener): () => void {
  pendingListeners.add(listener)
  listener(pendingCount)
  return () => pendingListeners.delete(listener)
}

export function pendingRequests(): number {
  return pendingCount
}

export interface RequestOptions extends Omit<AxiosRequestConfig, 'url' | 'data'> {
  /** 查询参数，会自动拼到 URL 上 */
  params?: Record<string, string | number | boolean | undefined>
  /** 请求体，对象会自动 JSON 序列化 */
  body?: unknown
  /** 超时毫秒数，默认 10 秒（规范 2.2.1（五）） */
  timeout?: number
  /** 失败重试次数，默认 2 次（规范 2.2.1（四）3） */
  retries?: number
  /** 外部取消信号：页面卸载或用户主动取消时传入 */
  signal?: AbortSignal
  /** 是否计入全局 loading（默认计入） */
  trackLoading?: boolean
  /** 指数退避基数（毫秒），默认 500ms */
  retryBaseDelayMs?: number
  /** 退避与 Retry-After 等待上限（毫秒），默认 30s */
  retryMaxDelayMs?: number
  /** 调用方指定的请求关联 ID；缺省由客户端生成并透传 X-Request-ID */
  requestId?: string
}

/** 后端统一信封 */
interface Envelope<T> {
  code: number
  msg: string
  data: T
  meta?: Record<string, unknown>
}

const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? ''

const client = axios.create({
  baseURL: BASE_URL,
  timeout: DEFAULT_TIMEOUT,
})

// 请求拦截：自动注入 Token（未登录时为空，登录页本身不受影响）。
// 导出成纯函数，测试可以直接验证请求头，不用模拟 Axios 的拦截器链。
export function applyAuthHeader<T extends { headers: Record<string, unknown> }>(config: T): T {
  if (authToken) config.headers.Authorization = `Bearer ${authToken}`
  return config
}

client.interceptors.request.use(applyAuthHeader)

/** HTTP 状态到通用业务码的兜底映射（与 Android 端 statusToCode 对齐） */
export function statusToBusinessCode(status: number): number {
  switch (status) {
    case 400:
      return 40001
    case 401:
      return 40101
    case 403:
      return 40301
    case 404:
      return 40400
    case 405:
      return 40501
    case 408:
      return 40801
    case 409:
      return 40901
    case 413:
      return 41301
    case 422:
      return 42201
    case 423:
      return 42301
    case 429:
      return 42901
    case 502:
      return 50201
    case 503:
      return 50301
    case 504:
      return 50401
    default:
      return status >= 500 && status <= 599 ? 50001 : 40001
  }
}

/** 解析 Retry-After（秒数或 HTTP-date），返回非负秒数；无法解析返回 undefined */
export function parseRetryAfter(
  value: string | number | null | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined
  }
  const text = String(value).trim()
  if (!text) return undefined
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    const seconds = Number(text)
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined
  }
  const target = Date.parse(text)
  if (!Number.isFinite(target)) return undefined
  return Math.max(0, Math.ceil((target - nowMs) / 1000))
}

function readHeader(headers: unknown, name: string): string | number | undefined {
  if (!headers || typeof headers !== 'object') return undefined
  const withGet = headers as { get?: (key: string) => unknown }
  if (typeof withGet.get === 'function') {
    const value = withGet.get(name) ?? withGet.get(name.toLowerCase())
    if (typeof value === 'string' || typeof value === 'number') return value
    if (typeof value === 'string') return value
  }
  const record = headers as Record<string, unknown>
  const lower = name.toLowerCase()
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === lower) {
      const value = record[key]
      if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : undefined
      if (typeof value === 'string' || typeof value === 'number') return value
    }
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim() !== '' ? value : ''
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function secondsFromAt(value: unknown, nowMs: number): number | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const parsed = Date.parse(value.includes(' ') ? value.replace(' ', 'T') : value)
  if (!Number.isFinite(parsed)) return undefined
  return Math.max(0, Math.ceil((parsed - nowMs) / 1000))
}

function retryAfterFromBody(
  payload: Record<string, unknown>,
  errorObj: Record<string, unknown> | undefined,
  meta: Record<string, unknown> | undefined,
  nowMs: number,
): number | undefined {
  const candidates: number[] = []
  const numericSources = [
    payload.retry_after_seconds,
    errorObj?.retry_after_seconds,
    meta?.retry_after_seconds,
  ]
  for (const raw of numericSources) {
    const value = asFiniteNumber(raw)
    if (value !== undefined && value >= 0) candidates.push(value)
  }
  const atSources = [payload.retry_after_at, errorObj?.retry_after_at, meta?.retry_after_at]
  for (const raw of atSources) {
    const value = secondsFromAt(raw, nowMs)
    if (value !== undefined) candidates.push(value)
  }
  const nestedMeta = errorObj?.meta
  if (isRecord(nestedMeta)) {
    const value = asFiniteNumber(nestedMeta.retry_after_seconds)
    if (value !== undefined && value >= 0) candidates.push(value)
    const atValue = secondsFromAt(nestedMeta.retry_after_at, nowMs)
    if (atValue !== undefined) candidates.push(atValue)
  }
  if (!candidates.length) return undefined
  return Math.max(...candidates)
}

export interface ParsedErrorBody {
  status: number
  message: string
  code: number
  machineCode: string
  details: unknown
  retryAfterSeconds?: number
  retryAfterAt?: string
  retryable: boolean
  recoveryClass: RecoveryClass
}

/**
 * 从错误响应体解析业务码/消息/details/等待时间。纯函数，契约 fixture 直接复用。
 * 消息优先级（Web/Android 统一）：顶层 msg > error.message > detail > 状态兜底；
 * details 优先顶层 details，其次 error.details，再次 FastAPI detail 数组；HTTP status 由调用方保留。
 */
export function parseErrorPayload(
  payload: unknown,
  status: number,
  options: {
    statusText?: string
    headers?: unknown
    nowMs?: number
    appendHint?: boolean
  } = {},
): ParsedErrorBody {
  const nowMs = options.nowMs ?? Date.now()
  const statusText = options.statusText ?? ''
  const env = isRecord(payload) ? payload : {}
  const errorObjRaw = env.error
  const errorObj = isRecord(errorObjRaw) ? errorObjRaw : undefined
  const meta = isRecord(env.meta) ? env.meta : undefined

  const errorMessage = asNonEmptyString(errorObj?.message)
  const topMsg = asNonEmptyString(env.msg)
  const detail = typeof env.detail === 'string' && env.detail.trim() !== '' ? env.detail : ''
  // 与 Android 端统一消息优先级：顶层 msg > error.message > detail > 默认文案
  let message = topMsg || errorMessage || detail
  if (!message && typeof errorObjRaw === 'string') message = errorObjRaw
  if (!message && typeof payload === 'string') {
    const text = payload.trim()
    if (status === 413) {
      // Nginx 等反代对超限请求返回 HTML 413：不把 HTML/英文错误页透出给用户，走状态兜底安全文案
      message = ''
    } else if (/^</.test(text)) {
      // 非 JSON 的 HTML 网关错误只保留去标签文本（不保留标签/脚本内容）
      message = text
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    } else {
      message = text
    }
  }

  // 业务码：顶层整数优先，其次 error.code（数字），最后按 HTTP status 兜底
  const topCode = asFiniteNumber(env.code)
  const errorCodeNumber = asFiniteNumber(errorObj?.code)
  const code =
    topCode !== undefined && topCode !== 0
      ? topCode
      : errorCodeNumber !== undefined && errorCodeNumber !== 0
        ? errorCodeNumber
        : statusToBusinessCode(status)
  const machineCode = asNonEmptyString(errorObj?.code)
  const details =
    env.details !== undefined && env.details !== null
      ? env.details
      : errorObj?.details !== undefined && errorObj.details !== null
        ? errorObj.details
        : Array.isArray(env.detail)
          ? env.detail
          : undefined

  const headerRetry = parseRetryAfter(readHeader(options.headers, 'retry-after'), nowMs)
  const bodyRetry = retryAfterFromBody(env, errorObj, meta, nowMs)
  const retryAfterSeconds = headerRetry !== undefined ? headerRetry : bodyRetry
  const retryableFlag = typeof errorObj?.retryable === 'boolean' ? errorObj.retryable : undefined
  const retryAfterAtRaw =
    asNonEmptyString(errorObj?.retry_after_at) ||
    asNonEmptyString(env.retry_after_at) ||
    asNonEmptyString(meta?.retry_after_at)
  const retryAfterAt = retryAfterAtRaw || undefined
  const retryable =
    retryableFlag ?? (RETRYABLE_STATUS.has(status) || status === 429 || status === 0)
  const recoveryClass = classifyRecovery({
    status,
    code,
    machineCode,
    retryable,
    retryAfterSeconds,
  })

  const finalMessage = options.appendHint
    ? describeStatus(status, statusText, message)
    : message || defaultStatusMessage(status)

  return {
    status,
    message: finalMessage,
    code,
    machineCode,
    details,
    retryAfterSeconds,
    retryAfterAt,
    retryable,
    recoveryClass,
  }
}

function defaultStatusMessage(status: number): string {
  if (status === 400) return '请求参数有误'
  if (status === 401) return '登录状态已失效，请重新登录'
  if (status === 403) return '当前账号没有访问该资源的权限'
  if (status === 404) return '接口或数据不存在'
  if (status === 409) return '操作冲突，请稍后再试'
  if (status === 413) return '请求内容过大，请减少内容或分批后重试'
  if (status === 422) return '请求参数校验失败'
  if (status === 429) return '请求过于频繁，请稍后再试'
  if (status === 502 || status === 503) {
    return '后端服务不可用，请稍后重试'
  }
  return `请求失败：${status}`
}

function describeStatus(status: number, statusText: string, detail: string): string {
  const hint =
    status === 401
      ? '登录状态已失效，请重新登录'
      : status === 403
        ? '当前账号没有访问该资源的权限'
        : status === 404
          ? '接口或数据不存在'
          : status === 413
            ? '请求内容过大，请减少内容或分批后重试'
            : status === 502 || status === 503
              ? '后端服务不可用，请稍后重试'
              : status === 500
                ? '服务器内部错误，请稍后重试'
                : `请求失败：${status} ${statusText}`
  return detail ? `${detail}（${hint}）` : hint
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    function onAbort(): void {
      clearTimeout(timer)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function toHttpError(error: unknown, timeout: number, traceId: string): HttpError {
  if (error instanceof HttpError) return error
  if (axios.isAxiosError(error)) {
    const axiosError = error as AxiosError<unknown>
    if (axiosError.code === 'ERR_CANCELED') {
      return new HttpError(0, '请求已取消', {
        machineCode: 'canceled',
        retryable: false,
        traceId,
      })
    }
    if (axiosError.response) {
      const status = axiosError.response.status
      const serverTrace = readHeader(axiosError.response.headers, 'x-request-id')
      const resolvedTrace =
        typeof serverTrace === 'string' && serverTrace.trim() !== ''
          ? serverTrace.trim()
          : typeof serverTrace === 'number'
            ? String(serverTrace)
            : traceId
      const parsed = parseErrorPayload(axiosError.response.data, status, {
        statusText: axiosError.response.statusText,
        headers: axiosError.response.headers,
        appendHint: true,
      })
      return new HttpError(status, parsed.message, {
        code: parsed.code,
        machineCode: parsed.machineCode,
        details: parsed.details,
        retryAfterSeconds: parsed.retryAfterSeconds,
        retryAfterAt: parsed.retryAfterAt,
        retryable: parsed.retryable,
        traceId: resolvedTrace,
      })
    }
    if (axiosError.code === 'ECONNABORTED' || axiosError.code === 'ETIMEDOUT') {
      return new HttpError(0, `请求超时（${timeout}ms），后端可能未响应`, {
        machineCode: 'timeout',
        retryable: true,
        traceId,
      })
    }
    return new HttpError(0, '无法连接后端服务，请确认后端已启动且地址配置正确', {
      machineCode: 'network',
      retryable: true,
      traceId,
    })
  }
  return new HttpError(0, error instanceof Error ? error.message : '未知网络错误', {
    machineCode: 'network',
    retryable: false,
    traceId,
  })
}

function isAxiosFailure(error: unknown): error is AxiosError {
  return axios.isAxiosError(error)
}

function isRetryableFailure(error: unknown, httpError: HttpError): boolean {
  if (httpError.machineCode === 'canceled') return false
  // 服务端显式 error.retryable=false（即使 503 等可重试状态）也不自动重试
  if (httpError.retryable === false) return false
  if (!isAxiosFailure(error)) return false
  const axiosError = error as AxiosError
  if (axiosError.code === 'ERR_CANCELED') return false
  // 4xx 中只有 408/425/429 可能值得重试；401/403/404/409/422 永不自动重试
  if (!axiosError.response) return true
  const status = axiosError.response.status
  if (status === 429) {
    // 429 不盲目重试：只有服务端明确给出 Retry-After（头或 body）才按等待时间重试
    return httpError.retryAfterSeconds !== undefined
  }
  return RETRYABLE_STATUS.has(status)
}

/** 计算下一次等待时间；超过上限或 Retry-After 过长返回 null（不重试） */
export function computeRetryDelayMs(
  attempt: number,
  retryAfterSeconds: number | undefined,
  options: {
    baseMs?: number
    maxMs?: number
    random?: () => number
  } = {},
): number | null {
  const baseMs = options.baseMs ?? DEFAULT_RETRY_BASE_MS
  const maxMs = options.maxMs ?? DEFAULT_RETRY_MAX_MS
  const random = options.random ?? Math.random
  // ±20% jitter：0.8–1.2
  const jitter = 0.8 + random() * 0.4
  const backoff = Math.min(maxMs, baseMs * 2 ** attempt) * jitter
  const retryAfterMs =
    retryAfterSeconds !== undefined && Number.isFinite(retryAfterSeconds)
      ? Math.max(0, retryAfterSeconds * 1000)
      : 0
  const delay = Math.max(backoff, retryAfterMs)
  if (!Number.isFinite(delay) || delay > maxMs) return null
  return delay
}

function unwrap<T>(response: AxiosResponse<Envelope<T>>, traceId: string): T {
  if (response.status === 204 || response.data === undefined || response.data === null) {
    return undefined as T
  }
  const payload = response.data
  if (typeof payload !== 'object' || typeof (payload as { code?: unknown }).code !== 'number') {
    // 非信封响应（仅 /health 等非业务端点会走到这里），原样返回
    return payload as unknown as T
  }
  if (payload.code !== 0) {
    const serverTrace = readHeader(response.headers, 'x-request-id')
    const resolvedTrace =
      typeof serverTrace === 'string' && serverTrace.trim() !== ''
        ? serverTrace.trim()
        : typeof serverTrace === 'number'
          ? String(serverTrace)
          : traceId
    const parsed = parseErrorPayload(payload, response.status, {
      statusText: response.statusText,
      headers: response.headers,
      appendHint: false,
    })
    throw new HttpError(response.status, parsed.message, {
      code: parsed.code,
      machineCode: parsed.machineCode,
      details: parsed.details,
      retryAfterSeconds: parsed.retryAfterSeconds,
      retryAfterAt: parsed.retryAfterAt,
      retryable: parsed.retryable,
      traceId: resolvedTrace,
    })
  }
  return { data: payload.data, meta: payload.meta } as T
}

export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const {
    params,
    body,
    timeout = DEFAULT_TIMEOUT,
    retries = DEFAULT_RETRIES,
    trackLoading = true,
    signal: externalSignal,
    headers,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_MS,
    retryMaxDelayMs = DEFAULT_RETRY_MAX_MS,
    requestId,
    ...rest
  } = options

  // POST 不重试：后端的 /v1/analyze、/v1/jobs 都不是幂等的，超时后重发可能多跑一次分析、
  // 多花一次模型调用。读接口重试是安全的，写接口交给用户手动重试。
  const method = (rest.method ?? 'GET').toUpperCase()
  const retryBudget = method === 'GET' || method === 'HEAD' ? retries : 0
  // 记下这次请求用的 token：迟到的 401 只能作废它自己的会话，不能踢掉之后新登录的账号
  const requestToken = authToken
  // 请求关联 ID：每次逻辑请求稳定一个值（重试沿用同一 ID），写入 X-Request-ID 并随错误对象返回
  const callerTrace = readHeader(headers, 'x-request-id')
  const traceId =
    (typeof requestId === 'string' && requestId.trim() !== '' ? requestId.trim() : '') ||
    (typeof callerTrace === 'string' && callerTrace.trim() !== '' ? callerTrace.trim() : '') ||
    createRequestId()

  if (trackLoading) {
    pendingCount += 1
    notifyPending()
  }

  try {
    let lastError: HttpError | undefined

    for (let attempt = 0; attempt <= retryBudget; attempt += 1) {
      try {
        const response = await client.request<Envelope<T>>({
          ...rest,
          url: path,
          method,
          params,
          ...(body !== undefined ? { data: body } : {}),
          timeout,
          signal: externalSignal,
          // 只有真的带请求体时才声明 Content-Type：GET 带它会触发不必要的预检
            headers: {
              ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
              ...(headers as Record<string, string> | undefined),
              'X-Request-ID': traceId,
            },
          })
        return unwrap<T>(response, traceId)
      } catch (error) {
        if (externalSignal?.aborted) {
          throw new HttpError(0, '请求已取消', {
            machineCode: 'canceled',
            retryable: false,
            traceId,
          })
        }
        const httpError = toHttpError(error, timeout, traceId)
        if (isRetryableFailure(error, httpError) && attempt < retryBudget) {
          const delay = computeRetryDelayMs(attempt, httpError.retryAfterSeconds, {
            baseMs: retryBaseDelayMs,
            maxMs: retryMaxDelayMs,
          })
          if (delay !== null) {
            lastError = httpError
            // 退避期间也能被取消：否则用户点了取消还要白等，还会用已取消的 signal 再发一次
            await sleep(delay, externalSignal)
            if (externalSignal?.aborted) {
              throw new HttpError(0, '请求已取消', {
                machineCode: 'canceled',
                retryable: false,
                traceId,
              })
            }
            continue
          }
        }
        // 401 交给上层（路由守卫 / 登录页）处理跳转，这里不直接跳，
        // 否则一个后台轮询接口失败就会把用户正在看的页面踹回登录页。
        // 但要把"登录已失效"广播出去，让 App 统一清会话并回登录页。
        if (httpError.status === 401 && !path.endsWith('/auth/login')) {
          window.dispatchEvent(
            new CustomEvent('insight:unauthorized', { detail: { token: requestToken } }),
          )
        }
        throw httpError
      }
    }

    throw lastError ?? new HttpError(0, '请求失败')
  } finally {
    if (trackLoading) {
      pendingCount -= 1
      notifyPending()
    }
  }
}

export const http = {
  get: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'GET' }),
  post: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'POST', body }),
  put: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'PUT', body }),
  patch: <T>(path: string, body?: unknown, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'PATCH', body }),
  delete: <T>(path: string, options?: RequestOptions) =>
    request<T>(path, { ...options, method: 'DELETE' }),
}
