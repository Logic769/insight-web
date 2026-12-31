import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))

vi.mock('axios', () => {
  const instance = {
    request: requestMock,
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
  }
  const isAxiosError = (error: unknown): boolean =>
    typeof error === 'object' &&
    error !== null &&
    (error as { isAxiosError?: boolean }).isAxiosError === true
  return {
    default: { create: vi.fn(() => instance), isAxiosError },
    isAxiosError,
  }
})

import {
  computeRetryDelayMs,
  http,
  HttpError,
  isCanceledError,
  parseErrorPayload,
  parseRetryAfter,
  pendingRequests,
  setAuthToken,
} from '@/api/http'
import {
  formatClock,
  getJob,
  isDegradedJob,
  isPartialJob,
  isTerminalJob,
  jobChangeFingerprint,
  jobStatusLabel,
  listJobs,
  normalizeJob,
  resumeJob,
  retryUntilMs,
  retryWaitMsOf,
  submitJob,
} from '@/api/jobs'

const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'contract')

function loadFixture<T = Record<string, unknown>>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as T
}

interface ErrorFixture {
  http_status: number
  headers: Record<string, string>
  body: Record<string, unknown>
}

function axiosErrorResponse(fixture: ErrorFixture) {
  return {
    isAxiosError: true,
    response: {
      status: fixture.http_status,
      statusText: 'ERROR',
      headers: fixture.headers,
      data: fixture.body,
    },
  }
}

function okResponse(data: unknown, status = 200) {
  return { status, statusText: 'OK', headers: {}, data }
}

afterEach(() => {
  requestMock.mockReset()
  setAuthToken('')
})

describe('共享契约 fixture：成功与分页', () => {
  it('articles-list 分页信封解包并保留 meta 分页口径', async () => {
    const fixture = loadFixture<{
      code: number
      msg: string
      data: unknown[]
      meta: Record<string, unknown>
    }>('articles-list.json')
    requestMock.mockResolvedValue(okResponse(fixture))
    const result = await http.get<{ data: unknown[]; meta: Record<string, unknown> }>(
      '/v1/articles',
    )
    expect(result.data).toHaveLength(2)
    expect(result.meta).toMatchObject({
      total: 2,
      limit: 20,
      offset: 0,
      sort: 'published_desc',
      undated_excluded: 1,
      total_scope: 'exact',
      has_more: false,
    })
  })

  it('search-keyword-truncated 保留 truncated/total/count 语义', async () => {
    const fixture = loadFixture<{ data: Record<string, unknown> }>('search-keyword-truncated.json')
    requestMock.mockResolvedValue(okResponse(fixture))
    const result = await http.get<{ data: Record<string, unknown> }>('/v1/search')
    expect(result.data).toMatchObject({
      query: '项目申报',
      total: 2000,
      count: 2,
      truncated: true,
      undated_excluded: 3,
      total_scope: 'candidate',
      has_more: true,
    })
    expect((result.data.groups as unknown[]).length).toBe(1)
  })

  it('204 / data:null 成功响应不崩', async () => {
    requestMock.mockResolvedValueOnce(okResponse(undefined, 204))
    await expect(http.get('/v1/me/history')).resolves.toBeUndefined()
    requestMock.mockResolvedValueOnce(okResponse({ code: 0, msg: 'ok', data: null }))
    const result = await http.get<{ data: null }>('/v1/me/history')
    expect(result.data).toBeNull()
    expect(pendingRequests()).toBe(0)
  })
})

describe('共享契约 fixture：错误解析（当前 wire 信封 + 旧 error 对象）', () => {
  const cases: Array<{
    file: string
    code: number
    machineCode: string
    retryAfter?: number
    retryable: boolean
    messagePart: string
  }> = [
    {
      file: 'error-401.json',
      code: 40101,
      machineCode: '',
      retryable: false,
      messagePart: '未登录或登录已过期',
    },
    {
      file: 'error-403.json',
      code: 40301,
      machineCode: '',
      retryable: false,
      messagePart: '无权执行',
    },
    {
      file: 'error-404-article.json',
      code: 40401,
      machineCode: '',
      retryable: false,
      messagePart: '文章不存在',
    },
    {
      file: 'error-404-checklist.json',
      code: 40402,
      machineCode: 'checklist_not_found',
      retryable: false,
      messagePart: '没有申报准备清单',
    },
    {
      file: 'error-409-lock.json',
      code: 40901,
      machineCode: '',
      retryable: false,
      messagePart: '正在生成',
    },
    {
      file: 'error-409-not-applicable.json',
      code: 40902,
      machineCode: '',
      retryable: false,
      messagePart: '不是项目申报类',
    },
    {
      file: 'error-409-job-not-resumable.json',
      code: 40903,
      machineCode: 'job_not_resumable',
      retryable: false,
      messagePart: '不可恢复',
    },
    {
      file: 'error-422-details.json',
      code: 42201,
      machineCode: '',
      retryable: false,
      messagePart: '参数校验失败',
    },
    {
      file: 'error-429-retry-after.json',
      code: 42901,
      machineCode: 'too_many_jobs',
      retryable: true,
      retryAfter: 2,
      messagePart: '作业过多',
    },
    {
      file: 'error-429-no-retry-after.json',
      code: 42901,
      machineCode: '',
      retryable: true,
      messagePart: '过于频繁',
    },
    {
      file: 'error-503-retry-after.json',
      code: 50301,
      machineCode: '',
      retryable: true,
      retryAfter: 3,
      messagePart: 'LLM 服务暂停',
    },
    {
      file: 'error-503-not-retryable.json',
      code: 50301,
      machineCode: 'llm_paused',
      retryable: false,
      messagePart: '服务暂停',
    },
    {
      file: 'error-msg-priority.json',
      code: 40001,
      machineCode: 'bad_request',
      retryable: false,
      messagePart: '顶层 msg 优先',
    },
    {
      file: 'error-500.json',
      code: 50001,
      machineCode: '',
      retryable: true,
      messagePart: '服务器内部错误',
    },
  ]

  for (const item of cases) {
    it(`${item.file} 保留 HTTP status / 业务码 / 消息 / Retry-After`, async () => {
      const fixture = loadFixture<ErrorFixture>(item.file)
      requestMock.mockRejectedValue(axiosErrorResponse(fixture))
      let caught: unknown
      try {
        await http.get('/v1/contract', { retries: 0 })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(HttpError)
      const err = caught as HttpError
      expect(err.status).toBe(fixture.http_status)
      expect(err.code).toBe(item.code)
      expect(err.machineCode).toBe(item.machineCode)
      expect(err.retryable).toBe(item.retryable)
      expect(err.message).toContain(item.messagePart)
      if (item.retryAfter !== undefined) expect(err.retryAfterSeconds).toBe(item.retryAfter)
      else expect(err.retryAfterSeconds).toBeUndefined()
    })
  }

  it('422 details 字段级校验错误完整保留，不自动重试', async () => {
    const fixture = loadFixture<ErrorFixture>('error-422-details.json')
    requestMock.mockRejectedValue(axiosErrorResponse(fixture))
    let caught: unknown
    try {
      await http.get('/v1/articles')
    } catch (error) {
      caught = error
    }
    const err = caught as HttpError
    expect(err.details).toEqual(fixture.body.details)
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('旧 {error:{code,message,details}} 形状同样解析并保留 details/机器码', async () => {
    const fixture = loadFixture<ErrorFixture>('error-422-legacy-error-object.json')
    requestMock.mockRejectedValue(axiosErrorResponse(fixture))
    let caught: unknown
    try {
      await http.get('/v1/contract', { retries: 0 })
    } catch (error) {
      caught = error
    }
    const err = caught as HttpError
    expect(err.status).toBe(422)
    expect(err.code).toBe(42201)
    expect(err.machineCode).toBe('validation_error')
    expect(err.message).toContain('参数校验失败')
    expect(err.details).toEqual([{ field: 'q', message: '不能为空' }])
    expect(err.retryable).toBe(false)
  })

  it('42201 业务失败（HTTP 200 + code!=0）也保留 details 与业务码，不重试', async () => {
    const fixture = loadFixture<ErrorFixture>('error-422-details.json')
    requestMock.mockResolvedValue(okResponse(fixture.body))
    let caught: unknown
    try {
      await http.get('/v1/articles')
    } catch (error) {
      caught = error
    }
    const err = caught as HttpError
    expect(err.status).toBe(200)
    expect(err.code).toBe(42201)
    expect(err.details).toEqual(fixture.body.details)
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('非 JSON / 空错误体不丢 HTTP status 与兜底消息', () => {
    const parsed = parseErrorPayload('<html>bad gateway</html>', 502, {
      statusText: 'Bad Gateway',
      appendHint: true,
    })
    expect(parsed.code).toBe(50201)
    expect(parsed.message).toContain('bad gateway')
    expect(parsed.message).toContain('后端服务不可用')
    const empty = parseErrorPayload(null, 404)
    expect(empty.code).toBe(40400)
    expect(empty.message).toBe('接口或数据不存在')
  })

  it('parseRetryAfter 支持秒数/HTTP-date/非法值', () => {
    expect(parseRetryAfter('5')).toBe(5)
    expect(parseRetryAfter(3)).toBe(3)
    expect(parseRetryAfter('0')).toBe(0)
    const now = Date.parse('2026-12-30T23:00:00Z')
    expect(parseRetryAfter('Wed, 30 Dec 2026 23:00:07 GMT', now)).toBe(7)
    expect(parseRetryAfter('not-a-date')).toBeUndefined()
    expect(parseRetryAfter('-1')).toBeUndefined()
    expect(parseRetryAfter(null)).toBeUndefined()
  })

  it('body 里的 retry_after_seconds/retry_after_at 也能作为等待依据', () => {
    const now = Date.parse('2026-12-30T23:04:03Z')
    const parsed = parseErrorPayload(
      {
        code: 42901,
        msg: '稍后再试',
        retry_after_seconds: 10,
        meta: { retry_after_at: '2026-12-30T23:04:33Z' },
      },
      429,
      { nowMs: now },
    )
    expect(parsed.retryAfterSeconds).toBe(30)
  })

  it('统一消息优先级 msg > error.message，并保留 FastAPI detail 数组到 details', () => {
    const priority = parseErrorPayload(
      {
        code: 40001,
        msg: '顶层 msg 优先',
        error: { code: 'bad_request', message: '内层 error.message 不应覆盖', retryable: false },
      },
      400,
    )
    expect(priority.message).toBe('顶层 msg 优先')
    expect(priority.message).not.toContain('内层')
    expect(parseErrorPayload({ error: { message: '仅内层消息' } }, 400).message).toBe('仅内层消息')
    expect(parseErrorPayload({ detail: '仅 detail 文本' }, 400).message).toBe('仅 detail 文本')

    const fixture = loadFixture<ErrorFixture>('error-422-fastapi-detail.json')
    const parsed = parseErrorPayload(fixture.body, fixture.http_status)
    expect(parsed.code).toBe(42201)
    expect(parsed.message).toBe('请求参数校验失败')
    expect(parsed.details).toEqual([
      { loc: ['query', 'q'], msg: 'field required', type: 'missing' },
      { loc: ['body', 'limit'], msg: 'ensure this value is greater than 0', type: 'value_error' },
    ])
    expect(parsed.retryable).toBe(false)
  })
})

describe('共享契约 fixture：job 状态、progress/attempts/partial/degraded', () => {
  it('旧 4 字段 queued job 缺省新字段不崩', () => {
    const job = normalizeJob(loadFixture<{ data: unknown }>('jobs-queued.json').data)
    expect(job).toMatchObject({
      id: 'job-1',
      status: 'queued',
      progress: null,
      attempts: null,
      partial: false,
      degraded: false,
      error_category: null,
    })
    expect(isTerminalJob(job)).toBe(false)
    expect(jobStatusLabel(job)).toBe('排队中')
  })

  it('running job 保留 progress/attempts/heartbeat', () => {
    const job = normalizeJob(loadFixture<{ data: unknown }>('jobs-running-progress.json').data)
    expect(job.status).toBe('running')
    expect(job.progress).toMatchObject({
      total: 6,
      succeeded: 2,
      running: 1,
      queued: 2,
      retryable: 1,
      failed: 0,
      skipped: 0,
      percent: 33,
    })
    expect(job.attempts).toMatchObject({
      max_attempts: 3,
      max_retry_count: 2,
      total_retries: 1,
      provider_attempts: 4,
      budget_deferrals: 0,
    })
    expect(job.heartbeat_at).toBe('2026-12-30T22:56:10Z')
    expect(isTerminalJob(job)).toBe(false)
    expect(jobStatusLabel(job)).toBe('运行中')
  })

  it('succeeded + partial=true 显示部分完成，不显示为完全成功', () => {
    const job = normalizeJob(loadFixture<{ data: unknown }>('jobs-succeeded-partial.json').data)
    expect(isTerminalJob(job)).toBe(true)
    expect(isPartialJob(job)).toBe(true)
    expect(isDegradedJob(job)).toBe(false)
    expect(job.error_category).toBe('partial_failure')
    expect(jobStatusLabel(job)).toBe('部分完成（成功 4 / 失败 1）')
  })

  it('succeeded + degraded=true 显示已降级完成（功能受限）', () => {
    const job = normalizeJob(loadFixture<{ data: unknown }>('jobs-succeeded-degraded.json').data)
    expect(isTerminalJob(job)).toBe(true)
    expect(isPartialJob(job)).toBe(false)
    expect(isDegradedJob(job)).toBe(true)
    expect(jobStatusLabel(job)).toBe('已降级完成（功能受限）')
  })

  it('failed job 保留脱敏错误与机器分类', () => {
    const job = normalizeJob(loadFixture<{ data: unknown }>('jobs-failed.json').data)
    expect(job.status).toBe('failed')
    expect(job.error).toBe('分析失败，请稍后重试')
    expect(job.error_category).toBe('provider_timeout')
    expect(isTerminalJob(job)).toBe(true)
    expect(jobStatusLabel(job)).toBe('失败')
  })

  it('cancelled 是终态且行为与旧状态兼容', () => {
    const job = normalizeJob(loadFixture<{ data: unknown }>('jobs-cancelled.json').data)
    expect(job.status).toBe('cancelled')
    expect(job.cancel_requested_at).toBe('2026-12-30T22:56:00Z')
    expect(job.terminal_reason).toBe('cancelled')
    expect(isTerminalJob(job)).toBe(true)
    expect(jobStatusLabel(job)).toBe('已取消')
  })

  it('预算延迟 queued job：retry_after 不是失败，按等待时间提示', () => {
    const job = normalizeJob(loadFixture<{ data: unknown }>('jobs-budget-deferred.json').data)
    expect(job.status).toBe('queued')
    expect(job.error_category).toBe('budget')
    expect(job.retry_after_seconds).toBe(57)
    const now = Date.parse('2026-12-30T23:04:03Z')
    expect(retryWaitMsOf(job, now)).toBe(57_000)
    expect(retryUntilMs(job, now)).toBe(Date.parse('2026-12-30T23:05:00Z'))
    const label = jobStatusLabel(job, now)
    expect(label).toBe('已暂停')
  })

  it('job 变化指纹按状态/阶段进度/重试计数变化，且对 by_stage 键序不敏感', () => {
    const running = normalizeJob(
      loadFixture<{ data: Record<string, unknown> }>('jobs-running-progress.json').data,
    )
    const copy = normalizeJob(JSON.parse(JSON.stringify(running)))
    expect(jobChangeFingerprint(running)).toBe(jobChangeFingerprint(copy))
    copy.progress!.succeeded = 3
    expect(jobChangeFingerprint(copy)).not.toBe(jobChangeFingerprint(running))
    const copy2 = normalizeJob(JSON.parse(JSON.stringify(running)))
    copy2.progress!.by_stage = { embedding: { queued: 2 }, classify: { running: 1, succeeded: 3 } }
    expect(jobChangeFingerprint(copy2)).toBe(jobChangeFingerprint(running))
    const copy3 = normalizeJob(JSON.parse(JSON.stringify(running)))
    copy3.attempts!.total_retries = 2
    expect(jobChangeFingerprint(copy3)).not.toBe(jobChangeFingerprint(running))
  })

  it('202 只代表已接收：submitJob 返回 queued 而不是完成，并带幂等键', async () => {
    const fixture = loadFixture<{ http_status: number; body: unknown }>('jobs-submit-accepted.json')
    requestMock.mockResolvedValue(okResponse(fixture.body, fixture.http_status))
    const job = await submitJob({ type: 'analyze', limit: 10 }, { idempotencyKey: 'idem-1' })
    expect(job.status).toBe('queued')
    expect(isTerminalJob(job)).toBe(false)
    const call = requestMock.mock.calls[0][0] as {
      method: string
      url: string
      headers: Record<string, string>
      timeout: number
    }
    expect(call.method).toBe('POST')
    expect(call.url).toBe('/v1/jobs')
    expect(call.headers['Idempotency-Key']).toBe('idem-1')
    expect(call.timeout).toBe(10_000)
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('GET /v1/jobs/{id} 与列表/恢复返回规范化 job', async () => {
    const running = loadFixture<{ data: unknown }>('jobs-running-progress.json')
    requestMock.mockResolvedValueOnce(okResponse(running))
    const job = await getJob('job/1')
    expect((requestMock.mock.calls[0][0] as { url: string }).url).toBe('/v1/jobs/job%2F1')
    expect(job.status).toBe('running')

    requestMock.mockResolvedValueOnce({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: {
        code: 0,
        msg: 'ok',
        data: [running.data as Record<string, unknown>],
        meta: { total: 1 },
      },
    })
    const page = await listJobs({ limit: 5, status: 'running' })
    expect(page.total).toBe(1)
    expect(page.items[0]!.id).toBe('job-1')

    requestMock.mockResolvedValueOnce(okResponse(running))
    const resumed = await resumeJob('job-1')
    expect(resumed.status).toBe('running')
    expect((requestMock.mock.calls[2][0] as { method: string; url: string }).url).toBe(
      '/v1/jobs/job-1/resume',
    )
  })

  it('isCanceledError 区分取消与普通错误', () => {
    expect(isCanceledError(new HttpError(0, '请求已取消', { machineCode: 'canceled' }))).toBe(true)
    expect(isCanceledError({ name: 'AbortError' })).toBe(true)
    expect(isCanceledError(new HttpError(500, 'boom'))).toBe(false)
    expect(isCanceledError(new Error('x'))).toBe(false)
  })

  it('computeRetryDelayMs：指数退避 + jitter + Retry-After + 上限', () => {
    const random = () => 0.5 // jitter = 1.0
    expect(computeRetryDelayMs(0, undefined, { random })).toBe(500)
    expect(computeRetryDelayMs(1, undefined, { random })).toBe(1000)
    expect(computeRetryDelayMs(2, undefined, { random })).toBe(2000)
    expect(computeRetryDelayMs(10, undefined, { random })).toBe(30_000)
    expect(computeRetryDelayMs(0, 2, { random })).toBe(2000)
    expect(computeRetryDelayMs(0, 60, { random })).toBeNull()
    expect(computeRetryDelayMs(0, undefined, { random, baseMs: 100, maxMs: 250 })).toBe(100)
    expect(computeRetryDelayMs(4, undefined, { random, baseMs: 100, maxMs: 250 })).toBe(250)
  })

  it('listJobs 不做自动重试（与 Android 一致，重试交给调用方/状态机）', async () => {
    const fixture = loadFixture<ErrorFixture>('error-503-retry-after.json')
    requestMock.mockRejectedValue(axiosErrorResponse(fixture))
    await expect(listJobs()).rejects.toMatchObject({ status: 503, retryAfterSeconds: 3 })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })
})

describe('jobs API 选项与模型边界', () => {
  afterEach(() => {
    requestMock.mockReset()
    vi.unstubAllGlobals()
  })

  it('submitJob 默认 payload/幂等键：crypto 不可用时回退 job- 前缀', async () => {
    requestMock.mockResolvedValue(
      okResponse({ code: 0, msg: 'ok', data: { id: 'j', status: 'queued' } }),
    )
    vi.stubGlobal('crypto', undefined)
    const job = await submitJob()
    expect(job.id).toBe('j')
    const config = requestMock.mock.calls[0][0] as {
      url: string
      data: unknown
      headers: Record<string, string>
      retries?: number
    }
    expect(config.url).toBe('/v1/jobs')
    expect(config.data).toEqual({})
    expect(config.headers['Idempotency-Key']).toMatch(/^job-/)
  })

  it('getJob/listJobs/resumeJob 正确透传 signal 与 timeout，列表参数完整', async () => {
    const controller = new AbortController()
    requestMock.mockResolvedValueOnce(
      okResponse({ code: 0, msg: 'ok', data: { id: 'j', status: 'running' } }),
    )
    await getJob('j', { signal: controller.signal, timeout: 5000 })
    const getConfig = requestMock.mock.calls[0][0] as {
      url: string
      signal?: AbortSignal
      timeout?: number
      retries?: number
      trackLoading?: boolean
    }
    expect(getConfig.url).toBe('/v1/jobs/j')
    expect(getConfig.signal).toBe(controller.signal)
    expect(getConfig.timeout).toBe(5000)

    requestMock.mockResolvedValueOnce({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { code: 0, msg: 'ok', data: [], meta: { total: 5 } },
    })
    const page = await listJobs(
      { limit: 2, offset: 0, status: 'queued' },
      { signal: controller.signal },
    )
    expect(page.total).toBe(5)
    const listConfig = requestMock.mock.calls[1][0] as {
      params: Record<string, unknown>
      signal?: AbortSignal
    }
    expect(listConfig.params).toEqual({ limit: 2, offset: 0, status: 'queued' })
    expect(listConfig.signal).toBe(controller.signal)

    requestMock.mockResolvedValueOnce(
      okResponse({ code: 0, msg: 'ok', data: { id: 'j', status: 'queued' } }),
    )
    await resumeJob('j', { timeout: 8000 })
    const resumeConfig = requestMock.mock.calls[2][0] as {
      method: string
      url: string
      timeout?: number
    }
    expect(resumeConfig.method).toBe('POST')
    expect(resumeConfig.url).toBe('/v1/jobs/j/resume')
    expect(resumeConfig.timeout).toBe(8000)
  })

  it('normalizeJob 对非对象/异常数值/缺省字段容错', () => {
    const empty = normalizeJob(null)
    expect(empty.id).toBe('')
    expect(empty.status).toBe('queued')
    expect(empty.progress).toBeNull()
    expect(empty.attempts).toBeNull()
    expect(empty.partial).toBe(false)
    expect(empty.degraded).toBe(false)
    expect(empty.error).toBeNull()

    const weird = normalizeJob({
      id: 'x',
      status: '',
      payload: { a: 1 },
      result: [1, 2],
      error: 123,
      progress: { total: 'bad', percent: 150, by_stage: { a: 1 } },
      attempts: { max_attempts: '3', total_retries: 2, by_category: [1] },
      retry_after_seconds: '5',
      partial: 'yes',
    })
    expect(weird.status).toBe('queued')
    expect(weird.error).toBeNull()
    expect(weird.progress).toMatchObject({ total: 0, percent: 100 })
    expect(weird.progress?.by_stage).toEqual({ a: 1 })
    expect(weird.attempts?.max_attempts).toBeNull()
    expect(weird.attempts?.total_retries).toBe(2)
    expect(weird.attempts?.by_category).toBeNull()
    expect(weird.retry_after_seconds).toBeNull()
    expect(weird.partial).toBe(false)
    const clampedLow = normalizeJob({ status: 'running', progress: { percent: -20 } })
    expect(clampedLow.progress?.percent).toBe(0)
  })

  it('状态文案/指纹/重试时间在边界输入下正确', () => {
    const base = normalizeJob({ id: 'j', status: 'succeeded' })
    expect(jobStatusLabel(base)).toBe('已完成')
    expect(jobStatusLabel({ ...base, status: 'failed' })).toBe('失败')
    expect(jobStatusLabel({ ...base, status: 'cancelled' })).toBe('已取消')
    expect(jobStatusLabel({ ...base, status: 'running' })).toBe('运行中')
    expect(jobStatusLabel(normalizeJob({ id: 'j', status: 'weird' }))).toBe('weird')
    expect(jobStatusLabel({ ...base, status: 'partial' })).toBe('部分完成（存在失败阶段）')
    expect(isTerminalJob(null)).toBe(false)
    expect(isTerminalJob(undefined)).toBe(false)
    expect(isPartialJob(null)).toBe(false)
    expect(isDegradedJob(null)).toBe(false)
    expect(isTerminalJob({ ...base, status: 'succeeded' })).toBe(true)
    expect(jobChangeFingerprint(null)).toBe('')
    expect(jobChangeFingerprint({ ...base, progress: null, attempts: null })).toContain(
      '"progress":null',
    )
    expect(
      jobChangeFingerprint(
        normalizeJob({
          status: 'running',
          progress: { by_stage: { b: [1, 2], a: { z: 1, y: 2 } } },
          attempts: { by_category: { k: 1 } },
        }),
      ),
    ).toContain('"progress"')

    const now = Date.parse('2026-12-30T23:00:00Z')
    expect(retryWaitMsOf({ ...base, status: 'queued' }, now)).toBeNull()
    expect(retryUntilMs({ ...base, status: 'queued' }, now)).toBeNull()
    const onlySeconds = normalizeJob({ status: 'queued', retry_after_seconds: 30 })
    expect(retryWaitMsOf(onlySeconds, now)).toBe(30_000)
    expect(retryUntilMs(onlySeconds, now)).toBe(now + 30_000)
    const onlyAt = normalizeJob({ status: 'queued', retry_after_at: '2026-12-30T23:00:12Z' })
    expect(retryWaitMsOf(onlyAt, now)).toBe(12_000)
    expect(retryUntilMs(onlyAt, now)).toBe(now + 12_000)
    const pastAt = normalizeJob({ status: 'queued', retry_after_at: '2026-12-30T22:00:00Z' })
    expect(retryWaitMsOf(pastAt, now)).toBe(0)
    expect(formatClock(now)).toMatch(/\d{2}:\d{2}/)
  })
})
