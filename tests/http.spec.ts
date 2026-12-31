import { afterEach, describe, expect, it, vi } from 'vitest'

const { requestMock } = vi.hoisted(() => ({
  requestMock: vi.fn(),
}))

vi.mock('axios', () => {
  const instance = {
    request: requestMock,
    interceptors: {
      request: { use: vi.fn() },
      response: { use: vi.fn() },
    },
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
  applyAuthHeader,
  currentAuthToken,
  http,
  HttpError,
  onPendingChange,
  parseErrorPayload,
  parseRetryAfter,
  pendingRequests,
  request,
  setAuthToken,
  statusToBusinessCode,
} from '@/api/http'

function okEnvelope(data: unknown, meta?: Record<string, unknown>) {
  return {
    status: 200,
    statusText: 'OK',
    headers: {},
    data: { code: 0, msg: 'ok', data, ...(meta ? { meta } : {}) },
  }
}

function failedResponse(status: number, msg: string) {
  return {
    isAxiosError: true,
    response: { status, statusText: 'ERROR', headers: {}, data: { code: 50001, msg } },
  }
}

describe('http 重试策略', () => {
  afterEach(() => {
    requestMock.mockReset()
    setAuthToken('')
  })

  it('请求拦截器注入 Authorization，未登录时保持空', () => {
    setAuthToken('token-1')
    const authenticated = applyAuthHeader<{ headers: Record<string, unknown> }>({ headers: {} })
    expect(authenticated.headers.Authorization).toBe('Bearer token-1')

    setAuthToken('')
    const anonymous = applyAuthHeader<{ headers: Record<string, unknown> }>({ headers: {} })
    expect(anonymous.headers.Authorization).toBeUndefined()
  })

  it('GET 遇到 503 会重试两次，共请求三次', async () => {
    requestMock.mockRejectedValue(failedResponse(503, '服务忙'))

    await expect(http.get('/v1/tags', { retries: 2 })).rejects.toBeInstanceOf(HttpError)
    expect(requestMock).toHaveBeenCalledTimes(3)
  })

  it('POST 默认不重试：非幂等写接口重发会多跑一次分析', async () => {
    requestMock.mockRejectedValue(failedResponse(503, '服务忙'))

    await expect(http.post('/v1/analyze', { limit: 1 })).rejects.toBeInstanceOf(HttpError)
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('POST 传了 retries 也不重试', async () => {
    requestMock.mockRejectedValue(failedResponse(502, '服务忙'))

    await expect(http.post('/v1/jobs', {}, { retries: 5 })).rejects.toBeInstanceOf(HttpError)
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('401 不重试，并提示登录状态已失效', async () => {
    requestMock.mockRejectedValue(failedResponse(401, ''))

    await expect(http.get('/v1/articles')).rejects.toMatchObject({ status: 401 })
    expect(requestMock).toHaveBeenCalledTimes(1)
    await expect(http.get('/v1/articles')).rejects.toThrow(/登录状态已失效/)
  })

  it('GET 成功时解包信封，并在结束后把 loading 计数归零', async () => {
    requestMock.mockResolvedValue(okEnvelope([{ id: 'a' }]))

    const result = await request<{ data: { id: string }[] }>('/v1/categories')
    expect(result.data[0].id).toBe('a')
    expect(pendingRequests()).toBe(0)
  })

  it('HTTP 200 但业务码非 0 时抛 HttpError', async () => {
    requestMock.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { code: 42201, msg: '参数校验失败', data: null },
    })

    await expect(http.get('/v1/articles')).rejects.toMatchObject({
      status: 200,
      message: '参数校验失败',
    })
  })

  it('外部取消抛 HttpError(0) 且不再重试', async () => {
    const controller = new AbortController()
    controller.abort()
    requestMock.mockRejectedValue({ isAxiosError: true, code: 'ERR_CANCELED' })

    await expect(http.get('/v1/tags', { signal: controller.signal })).rejects.toMatchObject({
      status: 0,
      message: '请求已取消',
    })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('飞行中取消会传递 signal，并抛取消错误', async () => {
    let rejectRequest: (error: unknown) => void = () => {}
    requestMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectRequest = reject
        }),
    )
    const controller = new AbortController()
    const pending = http.get('/v1/tags', { signal: controller.signal })

    await Promise.resolve()
    expect(requestMock.mock.calls[0][0].signal).toBe(controller.signal)

    controller.abort()
    rejectRequest({ isAxiosError: true, code: 'ERR_CANCELED' })
    await expect(pending).rejects.toMatchObject({ status: 0, message: '请求已取消' })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('超时错误映射为 HttpError(0)，retries=0 时不重试', async () => {
    requestMock.mockRejectedValue({ isAxiosError: true, code: 'ECONNABORTED' })

    await expect(http.get('/v1/tags', { retries: 0 })).rejects.toMatchObject({
      status: 0,
      message: expect.stringContaining('请求超时'),
    })
  })

  it('GET 网络错误会重试两次，共请求三次', async () => {
    requestMock.mockRejectedValue({ isAxiosError: true, code: 'ERR_NETWORK' })

    await expect(http.get('/v1/tags')).rejects.toBeInstanceOf(HttpError)
    expect(requestMock).toHaveBeenCalledTimes(3)
  })

  it('401 会广播 unauthorized 事件', async () => {
    const listener = vi.fn()
    window.addEventListener('insight:unauthorized', listener)
    requestMock.mockRejectedValue(failedResponse(401, ''))

    await expect(http.get('/v1/articles')).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledTimes(1)
    window.removeEventListener('insight:unauthorized', listener)
  })
})
describe('http 重试策略增强（Retry-After / 退避 / 中止 / 错误细节）', () => {
  afterEach(() => {
    requestMock.mockReset()
    setAuthToken('')
    vi.useRealTimers()
  })

  function responseError(status: number, data: unknown, headers: Record<string, string> = {}) {
    return {
      isAxiosError: true,
      response: { status, statusText: 'ERROR', headers, data },
    }
  }

  it('429 没有 Retry-After 时不盲目重试，直接抛出业务错误', async () => {
    requestMock.mockRejectedValue(responseError(429, { code: 42901, msg: '太频繁' }))
    await expect(http.get('/v1/tags')).rejects.toMatchObject({
      status: 429,
      code: 42901,
      message: expect.stringContaining('太频繁'),
    })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('429 带 Retry-After 时等待指定秒数后重试，不超过上限', async () => {
    vi.useFakeTimers()
    requestMock
      .mockRejectedValueOnce(
        responseError(429, { code: 42901, msg: '太频繁' }, { 'Retry-After': '1' }),
      )
      .mockResolvedValueOnce(okEnvelope(['ok']))
    const promise = http.get('/v1/tags', { retryBaseDelayMs: 10, retryMaxDelayMs: 5000 })
    const settled = vi.fn()
    void promise.then(settled, settled)
    await vi.advanceTimersByTimeAsync(999)
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await expect(promise).resolves.toEqual({ data: ['ok'], meta: undefined })
    expect(requestMock).toHaveBeenCalledTimes(2)
    expect(pendingRequests()).toBe(0)
  })

  it('503 的 Retry-After 超过客户端上限时不自动等待，保留等待秒数交给界面', async () => {
    requestMock.mockRejectedValue(
      responseError(503, { code: 50301, msg: '暂停' }, { 'Retry-After': '60' }),
    )
    await expect(http.get('/v1/tags', { retryMaxDelayMs: 30_000 })).rejects.toMatchObject({
      status: 503,
      retryAfterSeconds: 60,
    })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('503 无 Retry-After 时按 500ms/1000ms 指数退避重试两次', async () => {
    vi.useFakeTimers()
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5)
    requestMock.mockRejectedValue(responseError(503, { code: 50301, msg: '服务忙' }))
    const promise = http.get('/v1/tags')
    const settled = vi.fn()
    void promise.then(settled, settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(requestMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(499)
    expect(requestMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(requestMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(999)
    expect(requestMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(requestMock).toHaveBeenCalledTimes(3)
    await expect(promise).rejects.toBeInstanceOf(HttpError)
    randomSpy.mockRestore()
  })

  it('S-1：服务端显式 error.retryable=false 的 503 不自动重试', async () => {
    requestMock.mockRejectedValue(
      responseError(503, {
        code: 50301,
        msg: '服务暂停，请稍后再试',
        data: null,
        error: {
          code: 'llm_paused',
          status: 503,
          message: '服务暂停，请稍后再试',
          retryable: false,
        },
      }),
    )
    await expect(http.get('/v1/tags', { retries: 2 })).rejects.toMatchObject({
      status: 503,
      code: 50301,
      machineCode: 'llm_paused',
      retryable: false,
    })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('退避等待期间中止请求：不再重发，loading 计数归零', async () => {
    vi.useFakeTimers()
    requestMock.mockRejectedValue(responseError(503, { code: 50301, msg: '服务忙' }))
    const controller = new AbortController()
    const promise = http.get('/v1/tags', { signal: controller.signal, retryBaseDelayMs: 2000 })
    const settled = vi.fn()
    void promise.then(settled, settled)
    await Promise.resolve()
    await Promise.resolve()
    expect(requestMock).toHaveBeenCalledTimes(1)
    controller.abort()
    await expect(promise).rejects.toMatchObject({ status: 0, machineCode: 'canceled' })
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(pendingRequests()).toBe(0)
  })

  it('403/404/409/422 不自动重试，401 不重试', async () => {
    for (const status of [401, 403, 404, 409, 422]) {
      requestMock.mockReset()
      requestMock.mockRejectedValue(
        responseError(status, { code: status * 100 + 1, msg: '失败原因' }),
      )
      await expect(http.get('/v1/x')).rejects.toMatchObject({ status })
      expect(requestMock).toHaveBeenCalledTimes(1)
    }
  })

  it('错误体 details / 旧 error 对象 / 机器码都保留在 HttpError 上', async () => {
    requestMock.mockRejectedValue(
      responseError(422, {
        code: 42201,
        msg: '参数校验失败',
        data: null,
        details: [{ loc: ['query', 'limit'], msg: 'too small' }],
      }),
    )
    await expect(http.get('/v1/articles')).rejects.toMatchObject({
      status: 422,
      code: 42201,
      details: [{ loc: ['query', 'limit'], msg: 'too small' }],
    })

    requestMock.mockReset()
    requestMock.mockRejectedValue(
      responseError(404, {
        error: {
          code: 'checklist_not_found',
          status: 404,
          message: '没有清单',
          retryable: false,
          details: { reason: 'empty' },
        },
      }),
    )
    await expect(http.get('/v1/checklist')).rejects.toMatchObject({
      status: 404,
      machineCode: 'checklist_not_found',
      details: { reason: 'empty' },
      message: expect.stringContaining('没有清单'),
    })
  })

  it('非信封响应原样返回；POST 请求体带 Content-Type；GET 带 params', async () => {
    requestMock.mockResolvedValueOnce({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { status: 'ok' },
    })
    await expect(http.get('/health')).resolves.toEqual({ status: 'ok' })
    requestMock.mockResolvedValueOnce(okEnvelope({ ok: true }))
    await http.post('/v1/example', { a: 1 })
    const postConfig = requestMock.mock.calls[1][0] as {
      method: string
      headers: Record<string, string>
      data: unknown
    }
    expect(postConfig.method).toBe('POST')
    expect(postConfig.headers['Content-Type']).toBe('application/json')
    expect(postConfig.data).toEqual({ a: 1 })
    requestMock.mockResolvedValueOnce(okEnvelope([]))
    await http.get('/v1/list', { params: { limit: 5 } })
    expect((requestMock.mock.calls[2][0] as { params: unknown }).params).toEqual({ limit: 5 })
  })

  it('loading 监听器收到并发计数变化，取消订阅后不再回调', async () => {
    const listener = vi.fn()
    const off = onPendingChange(listener)
    expect(listener).toHaveBeenCalledWith(0)
    requestMock.mockResolvedValue(okEnvelope([]))
    await http.get('/v1/a')
    expect(listener).toHaveBeenLastCalledWith(0)
    expect(listener.mock.calls.map((c) => c[0])).toEqual([0, 1, 0])
    off()
    await http.get('/v1/a')
    expect(listener).toHaveBeenCalledTimes(3)
  })

  it('业务错误（HTTP 200 + code!=0）保留业务码与 details', async () => {
    requestMock.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: {
        code: 40902,
        msg: '该文章不是项目申报类',
        data: null,
        details: { reason: 'not_applicable' },
      },
    })
    await expect(http.get('/v1/articles/a/checklist')).rejects.toMatchObject({
      status: 200,
      code: 40902,
      details: { reason: 'not_applicable' },
      message: '该文章不是项目申报类',
    })
  })
})

describe('http 解析与端点覆盖补充', () => {
  afterEach(() => {
    requestMock.mockReset()
    setAuthToken('')
    vi.useRealTimers()
  })

  it('currentAuthToken 与 statusToBusinessCode 全映射', () => {
    setAuthToken('tok-x')
    expect(currentAuthToken()).toBe('tok-x')
    expect(statusToBusinessCode(400)).toBe(40001)
    expect(statusToBusinessCode(401)).toBe(40101)
    expect(statusToBusinessCode(403)).toBe(40301)
    expect(statusToBusinessCode(404)).toBe(40400)
    expect(statusToBusinessCode(409)).toBe(40901)
    expect(statusToBusinessCode(422)).toBe(42201)
    expect(statusToBusinessCode(423)).toBe(42301)
    expect(statusToBusinessCode(429)).toBe(42901)
    expect(statusToBusinessCode(500)).toBe(50001)
    expect(statusToBusinessCode(405)).toBe(40501)
    expect(statusToBusinessCode(408)).toBe(40801)
    expect(statusToBusinessCode(413)).toBe(41301)
    expect(statusToBusinessCode(502)).toBe(50201)
    expect(statusToBusinessCode(503)).toBe(50301)
    expect(statusToBusinessCode(504)).toBe(50401)
    expect(statusToBusinessCode(599)).toBe(50001)
    expect(statusToBusinessCode(418)).toBe(40001)
  })

  it('parseErrorPayload：detail/字符串 error/数字 error.code/嵌套 meta/数组头/布尔 retryable', () => {
    expect(parseErrorPayload({ detail: '详情消息' }, 500).message).toBe('详情消息')
    expect(parseErrorPayload({ error: '字符串错误' }, 500).message).toBe('字符串错误')
    const numericErrorCode = parseErrorPayload(
      { code: 'abc', msg: '', error: { code: 40001, message: '' } },
      400,
    )
    expect(numericErrorCode.code).toBe(40001)
    expect(numericErrorCode.machineCode).toBe('')
    expect(numericErrorCode.message).toBe('请求参数有误')

    const now = Date.parse('2026-12-30T23:00:00Z')
    const nested = parseErrorPayload(
      {
        error: {
          code: 'custom_code',
          message: '错误消息',
          details: { field: 'x' },
          retryable: false,
          meta: { retry_after_seconds: 7, retry_after_at: '2026-12-30T23:00:10Z' },
        },
      },
      409,
      { nowMs: now },
    )
    expect(nested.message).toBe('错误消息')
    expect(nested.machineCode).toBe('custom_code')
    expect(nested.details).toEqual({ field: 'x' })
    expect(nested.retryAfterSeconds).toBe(10)
    expect(nested.retryable).toBe(false)

    const topMeta = parseErrorPayload({ meta: { retry_after_seconds: 5 } }, 503, { nowMs: now })
    expect(topMeta.retryAfterSeconds).toBe(5)
    expect(topMeta.retryable).toBe(true)

    const headerArray = parseErrorPayload({ msg: '忙' }, 503, {
      headers: { 'Retry-After': ['6'] },
      nowMs: now,
      appendHint: false,
    })
    expect(headerArray.retryAfterSeconds).toBe(6)

    const headerGet = parseErrorPayload({ msg: '忙' }, 503, {
      headers: { get: (name: string) => (name === 'retry-after' ? '4' : null) },
      nowMs: now,
    })
    expect(headerGet.retryAfterSeconds).toBe(4)

    const spaceDate = parseErrorPayload(
      { error: { message: '稍后', retry_after_at: '2026-12-30 23:00:05Z' } },
      429,
      { nowMs: now },
    )
    expect(spaceDate.retryAfterSeconds).toBe(5)
    const invalidAt = parseErrorPayload({ retry_after_at: 'not-a-date' }, 429, { nowMs: now })
    expect(invalidAt.retryAfterSeconds).toBeUndefined()
    const emptyAt = parseErrorPayload({ retry_after_at: '' }, 429)
    expect(emptyAt.retryAfterSeconds).toBeUndefined()
    const topDetails = parseErrorPayload({ msg: 'x', details: [1], error: { details: [2] } }, 422)
    expect(topDetails.details).toEqual([1])
    const onlyErrorDetails = parseErrorPayload({ error: { details: [2] } }, 422)
    expect(onlyErrorDetails.details).toEqual([2])
    const errorOnlyDetailsNull = parseErrorPayload({ details: null, error: { details: null } }, 422)
    expect(errorOnlyDetailsNull.details).toBeUndefined()
  })

  it('parseErrorPayload 默认状态文案与 appendHint 分支', () => {
    expect(parseErrorPayload(null, 401).message).toBe('登录状态已失效，请重新登录')
    expect(parseErrorPayload(null, 403).message).toBe('当前账号没有访问该资源的权限')
    expect(parseErrorPayload(null, 404).message).toBe('接口或数据不存在')
    expect(parseErrorPayload(null, 429).message).toBe('请求过于频繁，请稍后再试')
    expect(parseErrorPayload(null, 503).message).toContain('后端服务不可用')
    expect(parseErrorPayload(null, 418).message).toBe('请求失败：418')
    expect(parseErrorPayload(null, 401, { appendHint: true }).message).toBe(
      '登录状态已失效，请重新登录',
    )
    expect(
      parseErrorPayload({ msg: '明细' }, 403, { statusText: 'Forbidden', appendHint: true })
        .message,
    ).toBe('明细（当前账号没有访问该资源的权限）')
    expect(
      parseErrorPayload({ msg: '明细' }, 503, { statusText: 'Unavailable', appendHint: true })
        .message,
    ).toContain('明细（后端服务不可用')
    expect(
      parseErrorPayload({ msg: '明细' }, 418, { statusText: 'Teapot', appendHint: true }).message,
    ).toBe('明细（请求失败：418 Teapot）')
  })

  it('parseRetryAfter 空串/数字/非法', () => {
    expect(parseRetryAfter('')).toBeUndefined()
    expect(parseRetryAfter('   ')).toBeUndefined()
    expect(parseRetryAfter(0)).toBe(0)
    expect(parseRetryAfter(Number.NaN)).toBeUndefined()
    expect(parseRetryAfter(-5)).toBeUndefined()
  })

  it('非 axios 异常/已包装 HttpError/ERR_CANCELED/retries=-1 分支', async () => {
    requestMock.mockRejectedValue(new Error('plain boom'))
    await expect(http.get('/v1/tags', { retries: 0 })).rejects.toMatchObject({
      status: 0,
      message: 'plain boom',
      machineCode: 'network',
    })
    requestMock.mockReset()

    requestMock.mockRejectedValue('string failure')
    await expect(http.get('/v1/tags', { retries: 0 })).rejects.toMatchObject({
      message: '未知网络错误',
    })
    requestMock.mockReset()

    const original = new HttpError(500, '已包装', { code: 50001 })
    requestMock.mockRejectedValue(original)
    await expect(http.get('/v1/tags', { retries: 0 })).rejects.toBe(original)
    requestMock.mockReset()

    requestMock.mockRejectedValue({ isAxiosError: true, code: 'ERR_CANCELED' })
    await expect(http.get('/v1/tags')).rejects.toMatchObject({
      status: 0,
      machineCode: 'canceled',
      message: '请求已取消',
    })
    expect(requestMock).toHaveBeenCalledTimes(1)
    requestMock.mockReset()

    await expect(http.get('/v1/tags', { retries: -1 })).rejects.toMatchObject({
      message: '请求失败',
    })
    expect(requestMock).not.toHaveBeenCalled()
  })

  it('http.put/patch/delete 方法透传；自定义 headers 与 trackLoading 分支', async () => {
    const listener = vi.fn()
    const off = onPendingChange(listener)
    requestMock.mockResolvedValue(okEnvelope({ ok: true }))
    await http.put('/v1/a', { x: 1 })
    await http.patch('/v1/a', { x: 2 }, { headers: { 'X-Trace': 't1' } })
    await http.delete('/v1/a', { trackLoading: false })
    const putConfig = requestMock.mock.calls[0][0] as {
      method: string
      headers: Record<string, string>
    }
    const patchConfig = requestMock.mock.calls[1][0] as {
      method: string
      headers: Record<string, string>
    }
    const delConfig = requestMock.mock.calls[2][0] as { method: string }
    expect(putConfig.method).toBe('PUT')
    expect(putConfig.headers['Content-Type']).toBe('application/json')
    expect(patchConfig.method).toBe('PATCH')
    expect(patchConfig.headers['X-Trace']).toBe('t1')
    expect(delConfig.method).toBe('DELETE')
    // delete 传 trackLoading:false：计数没有变化
    expect(listener.mock.calls.map((call) => call[0])).toEqual([0, 1, 0, 1, 0])
    off()
  })
})
