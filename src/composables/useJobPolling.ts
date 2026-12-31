import { getCurrentInstance, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import { HttpError } from '@/api/http'
import {
  getJob,
  isCanceledError,
  isDegradedJob,
  isPartialJob,
  isTerminalJob,
  jobChangeFingerprint,
  normalizeJob,
  retryWaitMsOf,
  type Job,
} from '@/api/jobs'

/** 轮询策略常量（与 Android 端 JobPollingPolicy 保持一致语义） */
export const JOB_POLL_INITIAL_MS = 1000
export const JOB_POLL_MAX_MS = 15_000
export const JOB_POLL_FACTOR = 1.5
export const JOB_POLL_SERVER_WAIT_MAX_MS = 60_000
export const JOB_POLL_TOTAL_TIMEOUT_MS = 30 * 60 * 1000
export const JOB_POLL_MAX_CONSECUTIVE_FAILURES = 5
export const JOB_POLL_NETWORK_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000] as const
export const JOB_POLL_JITTER_RATIO = 0.2

export type JobPollerPhase = 'idle' | 'polling' | 'paused' | 'manual' | 'stopped'

export type JobStopReason =
  | ''
  | 'terminal'
  | 'user'
  | 'timeout'
  | 'network'
  | 'not-found'
  | 'unauthorized'
  | 'forbidden'
  | 'rejected'
  | 'disposed'

export interface JobPollerSnapshot {
  phase: JobPollerPhase
  job: Job | null
  jobId: string
  inFlight: boolean
  error: string
  stopReason: JobStopReason
  pollCount: number
  consecutiveFailures: number
  intervalMs: number
  nextPollAt: number | null
  terminal: boolean
  partial: boolean
  degraded: boolean
}

export interface JobPollerDeps {
  fetchJob?: (id: string, options?: { signal?: AbortSignal }) => Promise<Job>
  now?: () => number
  random?: () => number
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void
  isHidden?: () => boolean
  onUpdate?: (snapshot: JobPollerSnapshot) => void
  initialIntervalMs?: number
  maxIntervalMs?: number
  factor?: number
  maxServerWaitMs?: number
  totalTimeoutMs?: number
  maxConsecutiveFailures?: number
  networkBackoffMs?: readonly number[]
}

export interface JobPoller {
  start: (input: Job | string) => void
  refreshNow: () => void
  stopPolling: () => void
  stop: (reason?: JobStopReason) => void
  dispose: () => void
  setHidden: (hidden: boolean) => void
  snapshot: () => JobPollerSnapshot
}

function emptySnapshot(initialIntervalMs: number): JobPollerSnapshot {
  return {
    phase: 'idle',
    job: null,
    jobId: '',
    inFlight: false,
    error: '',
    stopReason: '',
    pollCount: 0,
    consecutiveFailures: 0,
    intervalMs: initialIntervalMs,
    nextPollAt: null,
    terminal: false,
    partial: false,
    degraded: false,
  }
}

/** 轮询状态机（不依赖 Vue，可直接单测）：单飞、退避、隐藏暂停、卸载取消、28/30 分钟转手动 */
export function createJobPoller(deps: JobPollerDeps = {}): JobPoller {
  const fetchJob = deps.fetchJob ?? getJob
  const now = deps.now ?? (() => Date.now())
  const random = deps.random ?? (() => Math.random())
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimerFn =
    deps.clearTimer ?? ((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle))
  const initialIntervalMs = deps.initialIntervalMs ?? JOB_POLL_INITIAL_MS
  const maxIntervalMs = deps.maxIntervalMs ?? JOB_POLL_MAX_MS
  const factor = deps.factor ?? JOB_POLL_FACTOR
  const maxServerWaitMs = deps.maxServerWaitMs ?? JOB_POLL_SERVER_WAIT_MAX_MS
  const totalTimeoutMs = deps.totalTimeoutMs ?? JOB_POLL_TOTAL_TIMEOUT_MS
  const maxConsecutiveFailures = deps.maxConsecutiveFailures ?? JOB_POLL_MAX_CONSECUTIVE_FAILURES
  const networkBackoffMs = deps.networkBackoffMs ?? JOB_POLL_NETWORK_BACKOFF_MS

  let phase: JobPollerPhase = 'idle'
  let job: Job | null = null
  let jobId = ''
  let inFlight = false
  let errorMessage = ''
  let stopReason: JobStopReason = ''
  let pollCount = 0
  let consecutiveFailures = 0
  let intervalMs = initialIntervalMs
  let nextPollAt: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let controller: AbortController | null = null
  let generation = 0
  let startedAt = 0
  let forceResetInterval = false
  let hidden = false

  function snapshot(): JobPollerSnapshot {
    return {
      phase,
      job,
      jobId,
      inFlight,
      error: errorMessage,
      stopReason,
      pollCount,
      consecutiveFailures,
      intervalMs,
      nextPollAt,
      terminal: isTerminalJob(job),
      partial: isPartialJob(job),
      degraded: isDegradedJob(job),
    }
  }

  function emit(): void {
    deps.onUpdate?.(snapshot())
  }

  function clearPendingTimer(): void {
    if (timer !== null) {
      clearTimerFn(timer)
      timer = null
    }
    nextPollAt = null
  }

  function abortInFlight(): void {
    if (controller) {
      controller.abort()
      controller = null
    }
    inFlight = false
  }

  function schedule(delayMs: number): void {
    clearPendingTimer()
    if (phase !== 'polling' || hidden) return
    const targetGeneration = generation
    nextPollAt = now() + delayMs
    timer = setTimer(() => {
      timer = null
      nextPollAt = null
      if (targetGeneration !== generation || phase !== 'polling') return
      void poll()
    }, delayMs)
    emit()
  }

  function stopWith(nextPhase: JobPollerPhase, reason: JobStopReason): void {
    generation += 1
    clearPendingTimer()
    abortInFlight()
    phase = nextPhase
    stopReason = reason
    emit()
  }

  function start(input: Job | string): void {
    generation += 1
    clearPendingTimer()
    abortInFlight()
    const nextJob = typeof input === 'string' ? null : normalizeJob(input)
    jobId = typeof input === 'string' ? input : (nextJob?.id ?? '')
    job = nextJob
    errorMessage = ''
    stopReason = ''
    pollCount = 0
    consecutiveFailures = 0
    intervalMs = initialIntervalMs
    forceResetInterval = false
    startedAt = now()
    if (!jobId) {
      phase = 'idle'
      emit()
      return
    }
    if (job && isTerminalJob(job)) {
      phase = 'stopped'
      stopReason = 'terminal'
      emit()
      return
    }
    if (hidden || deps.isHidden?.()) {
      hidden = true
      phase = 'paused'
      emit()
      return
    }
    phase = 'polling'
    schedule(initialIntervalMs)
  }

  function stopPolling(): void {
    if (phase === 'idle') return
    stopWith('manual', 'user')
  }

  function stop(reason: JobStopReason = 'user'): void {
    generation += 1
    clearPendingTimer()
    abortInFlight()
    phase = 'stopped'
    stopReason = reason
    emit()
  }

  function dispose(): void {
    stop('disposed')
  }

  function handleFailure(err: unknown): void {
    if (err instanceof HttpError) {
      if (err.status === 404) {
        errorMessage = err.message || '作业不存在或已过期'
        stopWith('stopped', 'not-found')
        return
      }
      if (err.status === 401) {
        errorMessage = '登录状态已失效，请重新登录'
        stopWith('stopped', 'unauthorized')
        return
      }
      if (err.status === 403) {
        errorMessage = '当前账号无权查看该作业，请联系管理员'
        stopWith('stopped', 'forbidden')
        return
      }
      // 4xx（408/425/429 除外）属于请求本身或权限问题：重试必然再次失败，立即停止且不开放刷新。
      if (
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 408 &&
        err.status !== 425 &&
        err.status !== 429
      ) {
        errorMessage = err.message || '作业状态请求被拒绝'
        stopWith('stopped', 'rejected')
        return
      }
    }
    consecutiveFailures += 1
    errorMessage = err instanceof Error ? err.message : '作业状态刷新失败'
    if (consecutiveFailures >= maxConsecutiveFailures) {
      stopWith('manual', 'network')
      return
    }
    const retryAfterSeconds =
      err instanceof HttpError && typeof err.retryAfterSeconds === 'number'
        ? err.retryAfterSeconds
        : undefined
    let delay: number
    if (retryAfterSeconds !== undefined) {
      delay = Math.min(maxServerWaitMs, Math.max(intervalMs, retryAfterSeconds * 1000))
    } else {
      const index = Math.min(consecutiveFailures - 1, networkBackoffMs.length - 1)
      const base = networkBackoffMs[index]
      const jitter = 1 - JOB_POLL_JITTER_RATIO + random() * JOB_POLL_JITTER_RATIO * 2
      delay = Math.min(30_000, Math.max(0, Math.round(base * jitter)))
    }
    phase = 'polling'
    stopReason = ''
    schedule(delay)
  }

  async function poll(): Promise<void> {
    if (phase !== 'polling' || inFlight || hidden) return
    if (now() - startedAt >= totalTimeoutMs) {
      // 超过总等待时长不是失败：保留 jobId 与最后一次状态，转为手动刷新
      stopWith('manual', 'timeout')
      return
    }
    const requestGeneration = generation
    const myController = new AbortController()
    controller = myController
    inFlight = true
    emit()
    try {
      const raw = await fetchJob(jobId, { signal: myController.signal })
      if (requestGeneration !== generation) return
      controller = null
      inFlight = false
      pollCount += 1
      const hadFailures = consecutiveFailures > 0
      const next = normalizeJob(raw)
      const prevFingerprint = job ? jobChangeFingerprint(job) : ''
      const nextFingerprint = jobChangeFingerprint(next)
      job = next
      errorMessage = ''
      consecutiveFailures = 0
      if (isTerminalJob(next)) {
        phase = 'stopped'
        stopReason = 'terminal'
        clearPendingTimer()
        emit()
        return
      }
      if (hadFailures || forceResetInterval) {
        intervalMs = initialIntervalMs
        forceResetInterval = false
      } else if (prevFingerprint !== '' && prevFingerprint === nextFingerprint) {
        intervalMs = Math.min(maxIntervalMs, intervalMs * factor)
      } else {
        intervalMs = initialIntervalMs
      }
      const serverWait = retryWaitMsOf(next, now())
      let delay = intervalMs
      if (serverWait !== null) {
        delay = Math.min(maxServerWaitMs, Math.max(intervalMs, serverWait))
      }
      phase = 'polling'
      schedule(delay)
    } catch (err) {
      if (requestGeneration !== generation) return
      controller = null
      inFlight = false
      if (myController.signal.aborted) {
        emit()
        return
      }
      if (isCanceledError(err)) {
        // 非本状态机发起的取消（极少见）：不当作断网失败，按当前间隔继续
        schedule(intervalMs)
        return
      }
      pollCount += 1
      handleFailure(err)
    }
  }

  function refreshNow(): void {
    if (!jobId) return
    if (phase === 'stopped') {
      if (
        stopReason === 'terminal' ||
        stopReason === 'not-found' ||
        stopReason === 'unauthorized' ||
        stopReason === 'forbidden' ||
        stopReason === 'rejected' ||
        stopReason === 'disposed'
      ) {
        return
      }
      if (hidden) {
        phase = 'paused'
        emit()
        return
      }
      // stop('user'|'network' 等允许原因) 后仍可显式手动刷新：恢复 polling 再发起请求
      phase = 'polling'
    } else if (phase === 'manual' || phase === 'paused') {
      if (hidden || deps.isHidden?.()) {
        hidden = true
        phase = 'paused'
        emit()
        return
      }
      phase = 'polling'
    } else if (phase !== 'polling') {
      return
    }
    if (inFlight) return
    clearPendingTimer()
    consecutiveFailures = 0
    errorMessage = ''
    stopReason = ''
    intervalMs = initialIntervalMs
    forceResetInterval = true
    startedAt = now()
    void poll()
  }

  function setHidden(nextHidden: boolean): void {
    if (nextHidden === hidden) return
    hidden = nextHidden
    if (hidden) {
      if (phase === 'polling') {
        // 隐藏时暂停：清定时器并取消在途请求，退出期间不继续打点
        generation += 1
        clearPendingTimer()
        abortInFlight()
        phase = 'paused'
        emit()
      }
      return
    }
    if (phase === 'paused') {
      if (isTerminalJob(job)) {
        phase = 'stopped'
        stopReason = 'terminal'
        emit()
        return
      }
      phase = 'polling'
      // 回前台立即补拉一次
      schedule(0)
    }
  }

  return {
    start,
    refreshNow,
    stopPolling,
    stop,
    dispose,
    setHidden,
    snapshot,
  }
}

/** Vue 组合式封装：自动接管 visibilitychange、回前台补拉、卸载取消在途请求与定时器 */
export function useJobPolling(deps: JobPollerDeps = {}) {
  const initialIntervalMs = deps.initialIntervalMs ?? JOB_POLL_INITIAL_MS
  const state = ref<JobPollerSnapshot>(emptySnapshot(initialIntervalMs)) as Ref<JobPollerSnapshot>
  const poller = createJobPoller({
    ...deps,
    isHidden:
      deps.isHidden ??
      (() => typeof document !== 'undefined' && document.visibilityState === 'hidden'),
    onUpdate: (snap) => {
      state.value = snap
      deps.onUpdate?.(snap)
    },
  })

  function onVisibilityChange(): void {
    poller.setHidden(typeof document !== 'undefined' && document.visibilityState === 'hidden')
  }

  if (getCurrentInstance()) {
    onMounted(() => {
      if (typeof document === 'undefined') return
      document.addEventListener('visibilitychange', onVisibilityChange)
      poller.setHidden(document.visibilityState === 'hidden')
    })
    onBeforeUnmount(() => {
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
      poller.dispose()
    })
  }

  return {
    snapshot: state,
    start: (input: Job | string) => poller.start(input),
    refreshNow: () => poller.refreshNow(),
    stopPolling: () => poller.stopPolling(),
    stop: (reason: JobStopReason = 'user') => poller.stop(reason),
    dispose: () => poller.dispose(),
  }
}
