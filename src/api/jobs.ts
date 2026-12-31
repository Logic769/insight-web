/**
 * 异步作业 API 客户端与状态模型（GET/POST /v1/jobs）。
 *
 * 契约来源：news-insight/app/wire.py 信封 + wp4-queue-design.md §9.1。
 * - POST /v1/jobs 返回 202 只代表「已接收」，必须继续按 job.id 轮询，绝不当作完成；
 * - 旧字段 id/status/payload/result/error/created_at/started_at/finished_at 保持兼容；
 * - 新字段 progress/attempts/retry_after_at/retry_after_seconds/partial/degraded/
 *   error_category/heartbeat_at/analysis_run_id/run_uid 全部可空/带默认值。
 */
import { http, isCanceledError, type RequestOptions } from './http'

export type JobStatus = 'queued' | 'running' | 'succeeded' | 'partial' | 'failed' | 'cancelled'

export const JOB_TERMINAL_STATUSES: readonly string[] = [
  'succeeded',
  'partial',
  'failed',
  'cancelled',
]

export interface JobProgress {
  total: number
  succeeded: number
  running: number
  queued: number
  retryable: number
  failed: number
  skipped: number
  percent: number
  by_stage?: Record<string, unknown> | null
}

export interface JobAttempts {
  max_attempts?: number | null
  max_retry_count?: number | null
  total_retries?: number | null
  provider_attempts?: number | null
  budget_deferrals?: number | null
  by_category?: Record<string, unknown> | null
}

export interface Job {
  id: string
  status: JobStatus
  payload: unknown
  result: unknown
  error: string | null
  created_at: string | null
  started_at: string | null
  finished_at: string | null
  analysis_run_id?: string | null
  run_uid?: string | null
  heartbeat_at?: string | null
  progress?: JobProgress | null
  attempts?: JobAttempts | null
  retry_after_at?: string | null
  retry_after_seconds?: number | null
  partial?: boolean
  degraded?: boolean
  error_category?: string | null
  cancel_requested_at?: string | null
  terminal_reason?: string | null
  /** WP1 recovery 用户安全结构（旧服务缺失） */
  recovery?: JobRecovery | null
  /** WP9 v2：POST /v1/jobs 同 key 同 payload 重放时为 true（旧服务缺失按首次） */
  idempotent_replay?: boolean
  recovery_attempts?: number
  last_recovery_at?: string | null
}

export interface JobRecovery {
  state?: string
  paused?: boolean
  reason_code?: string
  reason?: string
  retry_after?: string | null
  retry_after_seconds?: number | null
  next_action?: string
  resume_available?: boolean
  auto_resume?: boolean
  auto_resume_enabled?: boolean
  auto_resume_attempts?: number
  auto_resume_max_attempts?: number
  auto_resume_exhausted?: boolean
}

export type JobViewState =
  | 'cancelled'
  | 'failed'
  | 'partial'
  | 'degraded'
  | 'succeeded'
  | 'paused'
  | 'queued'
  | 'running'
  | 'unknown'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function normalizeProgress(raw: unknown): JobProgress | null {
  if (!isRecord(raw)) return null
  return {
    total: numberOr(raw.total, 0),
    succeeded: numberOr(raw.succeeded, 0),
    running: numberOr(raw.running, 0),
    queued: numberOr(raw.queued, 0),
    retryable: numberOr(raw.retryable, 0),
    failed: numberOr(raw.failed, 0),
    skipped: numberOr(raw.skipped, 0),
    percent: Math.max(0, Math.min(100, numberOr(raw.percent, 0))),
    by_stage: isRecord(raw.by_stage) ? raw.by_stage : null,
  }
}

function normalizeAttempts(raw: unknown): JobAttempts | null {
  if (!isRecord(raw)) return null
  return {
    max_attempts: numberOrNull(raw.max_attempts),
    max_retry_count: numberOrNull(raw.max_retry_count),
    total_retries: numberOrNull(raw.total_retries),
    provider_attempts: numberOrNull(raw.provider_attempts),
    budget_deferrals: numberOrNull(raw.budget_deferrals),
    by_category: isRecord(raw.by_category) ? raw.by_category : null,
  }
}

function normalizeRecovery(raw: unknown): JobRecovery | null {
  if (!isRecord(raw)) return null
  return {
    state: typeof raw.state === 'string' ? raw.state : '',
    paused: raw.paused === true,
    reason_code: typeof raw.reason_code === 'string' ? raw.reason_code : '',
    reason: typeof raw.reason === 'string' ? raw.reason : '',
    retry_after: textOrNull(raw.retry_after),
    retry_after_seconds: numberOrNull(raw.retry_after_seconds),
    next_action: typeof raw.next_action === 'string' ? raw.next_action : 'none',
    resume_available: raw.resume_available === true,
    auto_resume: raw.auto_resume === true,
    auto_resume_enabled: raw.auto_resume_enabled === true,
    auto_resume_attempts: numberOr(raw.auto_resume_attempts, 0),
    auto_resume_max_attempts: numberOr(raw.auto_resume_max_attempts, 3),
    auto_resume_exhausted: raw.auto_resume_exhausted === true,
  }
}

/** 把后端任意 JSON（旧 job / WP4 增量字段 / 未来新增字段）规范化为 Job，缺省字段不崩 */
export function normalizeJob(raw: unknown): Job {
  const obj = isRecord(raw) ? raw : {}
  const rawStatus = typeof obj.status === 'string' && obj.status !== '' ? obj.status : 'queued'
  return {
    id: typeof obj.id === 'string' ? obj.id : '',
    status: rawStatus as JobStatus,
    payload: obj.payload ?? null,
    result: obj.result ?? null,
    error: textOrNull(obj.error),
    created_at: textOrNull(obj.created_at),
    started_at: textOrNull(obj.started_at),
    finished_at: textOrNull(obj.finished_at),
    analysis_run_id: textOrNull(obj.analysis_run_id),
    run_uid: textOrNull(obj.run_uid),
    heartbeat_at: textOrNull(obj.heartbeat_at),
    progress: normalizeProgress(obj.progress),
    attempts: normalizeAttempts(obj.attempts),
    retry_after_at: textOrNull(obj.retry_after_at),
    retry_after_seconds: numberOrNull(obj.retry_after_seconds),
    partial: obj.partial === true,
    degraded: obj.degraded === true,
    error_category: textOrNull(obj.error_category),
    cancel_requested_at: textOrNull(obj.cancel_requested_at),
    terminal_reason: textOrNull(obj.terminal_reason),
    recovery: normalizeRecovery(obj.recovery),
    idempotent_replay: obj.idempotent_replay === true,
    recovery_attempts: numberOr(obj.recovery_attempts, 0),
    last_recovery_at: textOrNull(obj.last_recovery_at),
  }
}

export function isTerminalJobStatus(status: string): boolean {
  return JOB_TERMINAL_STATUSES.includes(status)
}

export function isTerminalJob(job: Job | null | undefined): boolean {
  return Boolean(job && isTerminalJobStatus(job.status))
}

/** succeeded 且 partial=true，或 status 直接是 partial：表示部分目标失败但主流程完成 */
export function isPartialJob(job: Job | null | undefined): boolean {
  if (!job) return false
  return job.status === 'partial' || (job.status === 'succeeded' && job.partial === true)
}

/** degraded 表示阶段降级/embedding 未完成，UI 不得显示为完全成功 */
export function isDegradedJob(job: Job | null | undefined): boolean {
  return Boolean(job?.degraded)
}

const JOB_PAUSE_CATEGORIES = ['budget', 'circuit_open', 'kill_switch']

/**
 * WP9 冻结的客户端 view_state 派生（Web/Android 同逻辑，优先级见契约 §4.1）：
 * 不伪造 cancelled（仅服务端显式 status=cancelled）；paused 由 queued + recovery/error_category 派生；
 * partial/degraded 由标志位派生且不当作完全成功。
 */
export function deriveJobViewState(job: Job | null | undefined): JobViewState {
  if (!job) return 'unknown'
  const status = String(job.status || 'queued')
  if (status === 'cancelled') return 'cancelled'
  if (status === 'failed') return 'failed'
  if (status === 'partial' || (status === 'succeeded' && job.partial === true)) return 'partial'
  if (status === 'succeeded' && job.degraded === true) return 'degraded'
  if (status === 'succeeded') return 'succeeded'
  if (status === 'queued') {
    const category = (job.error_category ?? '').toLowerCase()
    const retryWait =
      typeof job.retry_after_seconds === 'number' &&
      Number.isFinite(job.retry_after_seconds) &&
      job.retry_after_seconds > 0 &&
      category !== ''
    const paused =
      job.recovery?.paused === true || JOB_PAUSE_CATEGORIES.includes(category) || retryWait
    return paused ? 'paused' : 'queued'
  }
  if (status === 'running') return 'running'
  return 'unknown'
}

export function isPausedJob(job: Job | null | undefined): boolean {
  return deriveJobViewState(job) === 'paused'
}

function parseTimeMs(value: string | null | undefined): number | null {
  if (!value) return null
  const parsed = Date.parse(value.includes(' ') ? value.replace(' ', 'T') : value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 服务端给出的最早继续时间（由 retry_after_seconds / retry_after_at 折算）。
 * 无服务端提示返回 null；返回毫秒（>=0，不封顶由调用方按上限处理）。
 */
export function retryWaitMsOf(job: Job, nowMs: number = Date.now()): number | null {
  const candidates: number[] = []
  if (typeof job.retry_after_seconds === 'number' && Number.isFinite(job.retry_after_seconds)) {
    candidates.push(Math.max(0, job.retry_after_seconds * 1000))
  }
  const at = parseTimeMs(job.retry_after_at)
  if (at !== null) candidates.push(Math.max(0, at - nowMs))
  if (!candidates.length) return null
  return Math.max(...candidates)
}

/** 服务端给出的预计继续时刻（毫秒时间戳），无提示返回 null */
export function retryUntilMs(job: Job, nowMs: number = Date.now()): number | null {
  const wait = retryWaitMsOf(job, nowMs)
  if (wait === null) return null
  const at = parseTimeMs(job.retry_after_at)
  return at !== null ? Math.max(at, nowMs + (job.retry_after_seconds ?? 0) * 1000) : nowMs + wait
}

export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

/** 面向界面的状态文案：partial/degraded 绝不显示成完全成功；queued+retry_after 不是失败 */
export function jobStatusLabel(job: Job, nowMs: number = Date.now()): string {
  const progress = job.progress
  if (isPartialJob(job)) {
    if (progress) {
      return `部分完成（成功 ${progress.succeeded} / 失败 ${progress.failed}）`
    }
    return '部分完成（存在失败阶段）'
  }
  if (job.status === 'succeeded') {
    if (job.degraded) return '已降级完成（功能受限）'
    return '已完成'
  }
  if (job.status === 'failed') return '失败'
  if (job.status === 'cancelled') return '已取消'
  if (deriveJobViewState(job) === 'paused') return '已暂停'
  if (job.status === 'queued') {
    const until = retryUntilMs(job, nowMs)
    if (until !== null) return `排队等待重试，预计 ${formatClock(until)} 后可继续`
    return '排队中'
  }
  if (job.status === 'running') return '运行中'
  return job.status
}

/** 作业状态变化指纹：状态、阶段进度或重试计数变化时轮询退避应重置为 1s */
export function jobChangeFingerprint(job: Job | null | undefined): string {
  if (!job) return ''
  const p = job.progress
  const a = job.attempts
  return JSON.stringify({
    status: job.status,
    progress: p
      ? [
          p.total,
          p.succeeded,
          p.running,
          p.queued,
          p.retryable,
          p.failed,
          p.skipped,
          p.percent,
          canonicalJson(p.by_stage ?? null),
        ]
      : null,
    attempts: a
      ? [
          a.max_attempts ?? null,
          a.max_retry_count ?? null,
          a.total_retries ?? null,
          a.provider_attempts ?? null,
          a.budget_deferrals ?? null,
          canonicalJson(a.by_category ?? null),
        ]
      : null,
    error_category: job.error_category ?? null,
    partial: Boolean(job.partial),
    degraded: Boolean(job.degraded),
    recovery: job.recovery
      ? [
          job.recovery.state ?? '',
          Boolean(job.recovery.paused),
          job.recovery.reason_code ?? '',
          job.recovery.next_action ?? '',
          job.recovery.retry_after_seconds ?? null,
          job.recovery.auto_resume_attempts ?? null,
        ]
      : null,
  })
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value ?? null)
}

export interface JobRequestOptions {
  signal?: AbortSignal
  timeout?: number
  idempotencyKey?: string
}

export interface JobListParams {
  limit?: number
  offset?: number
  status?: string
}

export interface JobListPage {
  items: Job[]
  total?: number
}

export function createIdempotencyKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // ignore
  }
  return `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function requestOptionsOf(
  options: JobRequestOptions,
  extra: Partial<RequestOptions> = {},
): RequestOptions {
  return {
    ...extra,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeout !== undefined ? { timeout: options.timeout } : {}),
  }
}

/** POST /v1/jobs —— 202 仅代表已接收，返回的 job 状态仍为 queued/running，由轮询接管 */
export async function submitJob(
  payload: Record<string, unknown> = {},
  options: JobRequestOptions = {},
): Promise<Job> {
  const headers: Record<string, string> = {
    'Idempotency-Key': options.idempotencyKey ?? createIdempotencyKey(),
  }
  const res = await http.post<{ data: unknown }>(
    '/v1/jobs',
    payload,
    requestOptionsOf(options, { retries: 0, headers }),
  )
  return normalizeJob(res.data)
}

/** GET /v1/jobs/{id} —— 轮询读取作业状态；保留服务端错误（含 Retry-After/details） */
export async function getJob(id: string, options: JobRequestOptions = {}): Promise<Job> {
  const path = `/v1/jobs/${encodeURIComponent(id)}`
  const reqOptions = requestOptionsOf(options, { retries: 0, trackLoading: false })
  const res =
    options.signal || options.timeout !== undefined
      ? await http.get<{ data: unknown }>(path, reqOptions)
      : await http.get<{ data: unknown }>(path, { retries: 0, trackLoading: false })
  return normalizeJob(res.data)
}

/** GET /v1/jobs —— 作业列表（管理员） */
export async function listJobs(
  params: JobListParams = {},
  options: JobRequestOptions = {},
): Promise<JobListPage> {
  const query: Record<string, string | number> = {}
  if (params.limit !== undefined) query.limit = params.limit
  if (params.offset !== undefined) query.offset = params.offset
  if (params.status) query.status = params.status
  const res = await http.get<{ data: unknown[]; meta?: { total?: number } }>(
    '/v1/jobs',
    requestOptionsOf(options, { params: query, retries: 0 }),
  )
  return {
    items: Array.isArray(res.data) ? res.data.map(normalizeJob) : [],
    total: res.meta?.total,
  }
}

/** POST /v1/jobs/{id}/resume —— 恢复/重试作业（管理员） */
export async function resumeJob(id: string, options: JobRequestOptions = {}): Promise<Job> {
  const path = `/v1/jobs/${encodeURIComponent(id)}/resume`
  const res = await http.post<{ data: unknown }>(
    path,
    undefined,
    requestOptionsOf(options, { retries: 0 }),
  )
  return normalizeJob(res.data)
}

export { isCanceledError }
