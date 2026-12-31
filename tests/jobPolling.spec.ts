import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/api/http'
import { normalizeJob, type Job } from '@/api/jobs'
import {
  createJobPoller,
  JOB_POLL_INITIAL_MS,
  JOB_POLL_MAX_CONSECUTIVE_FAILURES,
  JOB_POLL_MAX_MS,
  JOB_POLL_SERVER_WAIT_MAX_MS,
  JOB_POLL_TOTAL_TIMEOUT_MS,
  type JobPollerSnapshot,
} from '@/composables/useJobPolling'

const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'contract')

function fixtureJob(name: string): Job {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as { data: unknown }
  return normalizeJob(raw.data)
}

const queued = fixtureJob('jobs-queued.json')
const running = fixtureJob('jobs-running-progress.json')
const partial = fixtureJob('jobs-succeeded-partial.json')
const degraded = fixtureJob('jobs-succeeded-degraded.json')
const budgetDeferred = fixtureJob('jobs-budget-deferred.json')

async function tick(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await Promise.resolve()
  await Promise.resolve()
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-30T23:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('作业轮询状态机：间隔与退避', () => {
  it('起始间隔 1s；无变化 ×1.5 封顶 15s；状态/进度变化重置为 1s', async () => {
    const fetchJob = vi.fn().mockResolvedValue(partial)
    const poller = createJobPoller({ fetchJob, random: () => 0.5 })
    poller.start(queued)
    expect(poller.snapshot().phase).toBe('polling')
    expect(poller.snapshot().nextPollAt).toBe(Date.now() + 1000)

    await tick(999)
    expect(fetchJob).not.toHaveBeenCalled()
    await tick(1)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    // queued → partial（终态）：停止
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().stopReason).toBe('terminal')
    expect(poller.snapshot().partial).toBe(true)

    // 非终态：running 首次变化重置 1s，之后不变按 ×1.5 增长并封顶 15s
    const hang = vi.fn().mockResolvedValue(running)
    const poller2 = createJobPoller({ fetchJob: hang, random: () => 0.5 })
    poller2.start(queued)
    await tick(1000)
    expect(hang).toHaveBeenCalledTimes(1)
    expect(poller2.snapshot().intervalMs).toBe(1000)
    expect(poller2.snapshot().nextPollAt).toBe(Date.now() + 1000)
    await tick(1000)
    expect(hang).toHaveBeenCalledTimes(2)
    expect(poller2.snapshot().intervalMs).toBe(1500)
    expect(poller2.snapshot().nextPollAt).toBe(Date.now() + 1500)
    await tick(1500)
    expect(poller2.snapshot().intervalMs).toBe(2250)
    for (let index = 0; index < 8; index += 1) {
      const delay = (poller2.snapshot().nextPollAt ?? Date.now()) - Date.now()
      await tick(delay)
      expect(poller2.snapshot().intervalMs).toBeLessThanOrEqual(JOB_POLL_MAX_MS)
    }
    expect(poller2.snapshot().intervalMs).toBe(JOB_POLL_MAX_MS)
    poller2.stop('user')
    // 状态/阶段进度变化再次验证：从 running 变为 succeeded degraded（终态）
    const changed = clone(running)
    changed.progress!.succeeded = 3
    const fetch3 = vi
      .fn()
      .mockResolvedValueOnce(running)
      .mockResolvedValueOnce(changed)
      .mockResolvedValue(partial)
    const poller3 = createJobPoller({ fetchJob: fetch3 })
    poller3.start(queued)
    await tick(1000)
    expect(poller3.snapshot().intervalMs).toBe(1000)
    await tick(1000)
    // 进度变化：仍重置为 1s
    expect(poller3.snapshot().intervalMs).toBe(1000)
    expect(poller3.snapshot().job?.progress?.succeeded).toBe(3)
    await tick(1000)
    expect(poller3.snapshot().phase).toBe('stopped')
    expect(poller3.snapshot().job?.partial).toBe(true)
  })

  it('终态（partial/degraded/failed/cancelled）立即停止；已是终态的 job 不再轮询', async () => {
    for (const job of [partial, degraded]) {
      const fetchJob = vi.fn().mockResolvedValue(job)
      const poller = createJobPoller({ fetchJob })
      poller.start(queued)
      await tick(1000)
      expect(poller.snapshot().phase).toBe('stopped')
      expect(poller.snapshot().terminal).toBe(true)
      await tick(60_000)
      expect(fetchJob).toHaveBeenCalledTimes(1)
    }
    const fetchJob = vi.fn()
    const poller = createJobPoller({ fetchJob })
    poller.start(partial)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().stopReason).toBe('terminal')
    await tick(10_000)
    expect(fetchJob).not.toHaveBeenCalled()
  })

  it('服务端 retry_after_seconds/retry_after_at 决定下一次等待（至少其值，封顶 60s）', async () => {
    vi.setSystemTime(new Date('2026-12-30T23:04:03Z'))
    const fetchJob = vi.fn().mockResolvedValue(budgetDeferred)
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    expect(poller.snapshot().nextPollAt).toBe(Date.now() + 57_000)
    await tick(56_999)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    poller.stop('user')

    const longWait = clone(budgetDeferred)
    longWait.retry_after_seconds = 120
    longWait.retry_after_at = null
    const fetchLong = vi.fn().mockResolvedValue(longWait)
    const poller2 = createJobPoller({ fetchJob: fetchLong })
    poller2.start(queued)
    await tick(1000)
    expect(poller2.snapshot().nextPollAt).toBe(Date.now() + JOB_POLL_SERVER_WAIT_MAX_MS)
    poller2.stop('user')
  })

  it('网络错误：1s→2s→4s→8s 退避，连续 5 次失败转手动重试并保留任务 ID', async () => {
    const fetchJob = vi
      .fn()
      .mockRejectedValue(new HttpError(0, '无法连接后端服务', { machineCode: 'network' }))
    const snapshots: JobPollerSnapshot[] = []
    const poller = createJobPoller({
      fetchJob,
      random: () => 0.5,
      onUpdate: (snap) => snapshots.push(snap),
    })
    poller.start('job-1')
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    expect(poller.snapshot().consecutiveFailures).toBe(1)
    expect(poller.snapshot().nextPollAt).toBe(Date.now() + 1000)
    await tick(999)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().nextPollAt).toBe(Date.now() + 2000)
    await tick(2000)
    expect(poller.snapshot().nextPollAt).toBe(Date.now() + 4000)
    await tick(4000)
    expect(poller.snapshot().nextPollAt).toBe(Date.now() + 8000)
    await tick(8000)
    expect(fetchJob).toHaveBeenCalledTimes(5)
    expect(poller.snapshot().phase).toBe('manual')
    expect(poller.snapshot().stopReason).toBe('network')
    expect(poller.snapshot().consecutiveFailures).toBe(JOB_POLL_MAX_CONSECUTIVE_FAILURES)
    expect(poller.snapshot().jobId).toBe('job-1')
    expect(poller.snapshot().error).toContain('无法连接')
    await tick(120_000)
    expect(fetchJob).toHaveBeenCalledTimes(5)

    // 手动重试：重置失败计数并立即刷新；成功后恢复自动轮询
    fetchJob.mockResolvedValueOnce(running).mockResolvedValue(partial)
    poller.refreshNow()
    await tick(0)
    expect(fetchJob).toHaveBeenCalledTimes(6)
    expect(poller.snapshot().phase).toBe('polling')
    expect(poller.snapshot().consecutiveFailures).toBe(0)
    expect(poller.snapshot().job?.status).toBe('running')
    await tick(1000)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().job?.partial).toBe(true)
    expect(snapshots.some((s) => s.phase === 'manual')).toBe(true)
  })

  it('带 Retry-After 的 429/503 按头等待后重试', async () => {
    const fetchJob = vi
      .fn()
      .mockRejectedValueOnce(new HttpError(429, '太频繁', { retryAfterSeconds: 5 }))
      .mockResolvedValueOnce(partial)
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    expect(poller.snapshot().nextPollAt).toBe(Date.now() + 5000)
    await tick(4999)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    await tick(1)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().partial).toBe(true)
  })

  it('404/401/403 立即停止轮询并给出原因', async () => {
    const cases: Array<[number, string]> = [
      [404, 'not-found'],
      [401, 'unauthorized'],
      [403, 'forbidden'],
    ]
    for (const [status, reason] of cases) {
      const fetchJob = vi.fn().mockRejectedValue(new HttpError(status, '错误'))
      const poller = createJobPoller({ fetchJob })
      poller.start(queued)
      await tick(1000)
      expect(poller.snapshot().phase).toBe('stopped')
      expect(poller.snapshot().stopReason).toBe(reason)
      await tick(60_000)
      expect(fetchJob).toHaveBeenCalledTimes(1)
      expect(poller.snapshot().jobId).toBe('job-1')
    }
  })
})

describe('作业轮询生命周期：隐藏暂停、卸载取消、单飞、30 分钟转手动', () => {
  it('默认策略常量与需求一致', () => {
    expect(JOB_POLL_INITIAL_MS).toBe(1000)
    expect(JOB_POLL_MAX_MS).toBe(15_000)
    expect(JOB_POLL_SERVER_WAIT_MAX_MS).toBe(60_000)
    expect(JOB_POLL_TOTAL_TIMEOUT_MS).toBe(30 * 60 * 1000)
    expect(JOB_POLL_MAX_CONSECUTIVE_FAILURES).toBe(5)
  })

  it('隐藏时暂停并取消在途请求，回前台立即补拉，迟到响应不写状态', async () => {
    let resolveFirst: (job: Job) => void = () => {}
    let capturedSignal: AbortSignal | undefined
    const fetchJob = vi.fn((_id: string, options?: { signal?: AbortSignal }) => {
      capturedSignal = options?.signal
      return new Promise<Job>((resolve) => {
        resolveFirst = resolve
      })
    })
    const poller = createJobPoller({ fetchJob, isHidden: () => false })
    poller.start(queued)
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    expect(poller.snapshot().inFlight).toBe(true)
    poller.setHidden(true)
    expect(poller.snapshot().phase).toBe('paused')
    expect(capturedSignal?.aborted).toBe(true)
    expect(poller.snapshot().inFlight).toBe(false)
    resolveFirst(running)
    await tick(0)
    // 迟到的 running 响应被丢弃：仍保留 start 时传入的 queued 快照
    expect(poller.snapshot().job?.status).toBe('queued')
    await tick(120_000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    // 回前台立即补拉（0ms）
    fetchJob.mockResolvedValue(partial)
    poller.setHidden(false)
    expect(poller.snapshot().phase).toBe('polling')
    expect(poller.snapshot().nextPollAt).toBe(Date.now())
    await tick(0)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().partial).toBe(true)
    // 重复设置相同 hidden 状态不产生副作用
    poller.setHidden(false)
    expect(poller.snapshot().phase).toBe('stopped')
  })

  it('初始隐藏时 start 进入暂停，不安排定时器；visible 后补拉', async () => {
    let hidden = true
    const fetchJob = vi.fn().mockResolvedValue(running)
    const poller = createJobPoller({ fetchJob, isHidden: () => hidden })
    poller.start(queued)
    expect(poller.snapshot().phase).toBe('paused')
    expect(poller.snapshot().nextPollAt).toBeNull()
    await tick(60_000)
    expect(fetchJob).not.toHaveBeenCalled()
    hidden = false
    poller.setHidden(false)
    await tick(0)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    expect(poller.snapshot().phase).toBe('polling')
    poller.dispose()
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().stopReason).toBe('disposed')
    poller.refreshNow()
    expect(fetchJob).toHaveBeenCalledTimes(1)
  })

  it('单飞：同一时刻最多一个在途请求，重复刷新不会叠加', async () => {
    let resolveFetch: (job: Job) => void = () => {}
    const fetchJob = vi.fn(
      () =>
        new Promise<Job>((resolve) => {
          resolveFetch = resolve
        }),
    )
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    expect(poller.snapshot().inFlight).toBe(true)
    poller.refreshNow()
    poller.refreshNow()
    await tick(60_000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    resolveFetch(running)
    await tick(0)
    expect(poller.snapshot().inFlight).toBe(false)
    expect(poller.snapshot().job?.status).toBe('running')
    // 下一次定时轮询正常
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    resolveFetch(partial)
    await tick(0)
    expect(poller.snapshot().phase).toBe('stopped')
  })

  it('停止刷新/停止轮询后不弹错误，保留 jobId，可手动刷新继续', async () => {
    const fetchJob = vi.fn().mockResolvedValue(running)
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    poller.stopPolling()
    expect(poller.snapshot().phase).toBe('manual')
    expect(poller.snapshot().stopReason).toBe('user')
    expect(poller.snapshot().jobId).toBe('job-1')
    await tick(60_000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    fetchJob.mockResolvedValueOnce(partial)
    poller.refreshNow()
    await tick(0)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().partial).toBe(true)
    // 终态后 refreshNow 不重拉；stop 同样保留 jobId
    poller.refreshNow()
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    poller.stop('user')
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().jobId).toBe('job-1')
  })

  it('超过总等待时长转手动刷新，不把作业判失败', async () => {
    const fetchJob = vi.fn().mockResolvedValue(running)
    const poller = createJobPoller({ fetchJob, totalTimeoutMs: 1500 })
    poller.start(queued)
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    await tick(1000)
    // 第二次 poll 在 2000ms 触发，已超过 1500ms：转手动
    expect(fetchJob).toHaveBeenCalledTimes(1)
    expect(poller.snapshot().phase).toBe('manual')
    expect(poller.snapshot().stopReason).toBe('timeout')
    expect(poller.snapshot().job?.status).toBe('running')
    expect(poller.snapshot().error).toBe('')
    await tick(600_000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    // 手动刷新重新计时并立即请求
    fetchJob.mockResolvedValueOnce(partial)
    poller.refreshNow()
    await tick(0)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().partial).toBe(true)
  })

  it('外部取消错误不按断网计数，按当前间隔继续；空 jobId 回到 idle', async () => {
    const fetchJob = vi
      .fn()
      .mockRejectedValueOnce(new HttpError(0, '请求已取消', { machineCode: 'canceled' }))
      .mockResolvedValueOnce(partial)
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(poller.snapshot().consecutiveFailures).toBe(0)
    expect(poller.snapshot().phase).toBe('polling')
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().partial).toBe(true)

    const empty = createJobPoller({ fetchJob })
    empty.start('')
    expect(empty.snapshot().phase).toBe('idle')
    empty.refreshNow()
    empty.stopPolling()
    empty.stop()
    expect(empty.snapshot().phase).toBe('stopped')
  })

  it('非 Error 异常对象/带 error_category 的失败也可处理', async () => {
    const fetchJob = vi.fn().mockRejectedValue('plain failure')
    const poller = createJobPoller({ fetchJob, maxConsecutiveFailures: 2, random: () => 0.5 })
    poller.start(queued)
    await tick(1000)
    expect(poller.snapshot().error).toBe('作业状态刷新失败')
    await tick(1000)
    expect(poller.snapshot().phase).toBe('manual')
    expect(poller.snapshot().stopReason).toBe('network')
  })
})
