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
  return { default: { create: vi.fn(() => instance), isAxiosError }, isAxiosError }
})

import { http, HttpError, setAuthToken } from '@/api/http'
import { listSources, resetSourceCache } from '@/api/sources'
import { listIndustries, resetIndustryCache } from '@/api/industries'
import { listTags, resetTagCache } from '@/api/tags'
import { retryAfterDelayMs, RETRY_AFTER_MAX_MS } from '@/utils/retryAfter'
import { safeErrorText, userSafeMessage } from '@/utils/safeMessage'
import { enhanceLazyImages } from '@/utils/lazyImages'

afterEach(() => {
  requestMock.mockReset()
  vi.restoreAllMocks()
  setAuthToken('')
})

describe('WP5 trace ID 与错误脱敏', () => {
  it('每个逻辑请求生成并透传 X-Request-ID，重试沿用同一 ID', async () => {
    requestMock.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 503,
        statusText: 'ERR',
        headers: {},
        data: { code: 50301, msg: '服务忙' },
      },
    })
    await expect(
      http.get('/v1/tags', { retries: 1, retryBaseDelayMs: 1, retryMaxDelayMs: 5 }),
    ).rejects.toBeInstanceOf(HttpError)
    expect(requestMock).toHaveBeenCalledTimes(2)
    const ids = requestMock.mock.calls.map(
      (call) => (call[0] as { headers: Record<string, string> }).headers['X-Request-ID'],
    )
    expect(typeof ids[0]).toBe('string')
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toBe(ids[0])
  })

  it('调用方可指定 requestId；错误对象携带 traceId 且服务端回显优先', async () => {
    requestMock.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 429,
        statusText: 'TOO_MANY',
        headers: { 'X-Request-ID': 'server-trace-9' },
        data: { code: 42901, msg: '太频繁' },
      },
    })
    const error = await http
      .get('/v1/articles', { retries: 0, requestId: 'client-trace-1' })
      .catch((e) => e)
    expect(error).toBeInstanceOf(HttpError)
    expect(errors(error).traceId).toBe('server-trace-9')
    const config = requestMock.mock.calls[0]?.[0] as { headers: Record<string, string> }
    expect(config.headers['X-Request-ID']).toBe('client-trace-1')
  })

  it('网络错误也携带客户端 traceId', async () => {
    requestMock.mockRejectedValue({ isAxiosError: true, code: 'ECONNABORTED' })
    const error = await http.get('/v1/articles', { retries: 0 }).catch((e) => e)
    expect(error).toBeInstanceOf(HttpError)
    expect(errors(error).traceId).toBeTruthy()
  })

  it('HTTP 200 业务失败也携带 traceId', async () => {
    requestMock.mockResolvedValue({
      status: 200,
      statusText: 'OK',
      headers: { 'x-request-id': 'biz-trace-3' },
      data: { code: 42201, msg: '参数校验失败', data: null },
    })
    const error = await http.get('/v1/articles').catch((e) => e)
    expect(errors(error).traceId).toBe('biz-trace-3')
  })

  it('userSafeMessage 过滤堆栈/SQL/内部 URL/token，保留正常用户文案', () => {
    expect(userSafeMessage('清单正在生成，请稍后重试', '兜底')).toBe('清单正在生成，请稍后重试')
    expect(userSafeMessage('Traceback: boom', '兜底')).toBe('兜底')
    expect(userSafeMessage('Error: at foo.py:12', '兜底')).toBe('兜底')
    expect(userSafeMessage('SELECT * FROM users', '兜底')).toBe('兜底')
    expect(userSafeMessage('see https://internal/api', '兜底')).toBe('兜底')
    expect(userSafeMessage('token=abc', '兜底')).toBe('兜底')
    expect(safeErrorText(new Error('stack trace here'), '安全兜底')).toBe('安全兜底')
  })

  it('userSafeMessage 覆盖 Python 异常类名与典型 JS/Python 栈帧', () => {
    expect(userSafeMessage('ValueError: invalid literal for int()', '兜底')).toBe('兜底')
    expect(userSafeMessage('KeyError: missing_key', '兜底')).toBe('兜底')
    expect(userSafeMessage('at foo (bar.js:1:2)', '兜底')).toBe('兜底')
    expect(userSafeMessage('at foo.py:12', '兜底')).toBe('兜底')
    expect(userSafeMessage('File "app.py", line 42', '兜底')).toBe('兜底')
    expect(userSafeMessage('清单正在生成，请稍后重试', '兜底')).toBe('清单正在生成，请稍后重试')
    expect(userSafeMessage('Error: boom', '兜底')).toBe('兜底')
    expect(userSafeMessage('Exception: boom', '兜底')).toBe('兜底')
  })

  it('safeErrorText 展示安全 traceId 请求编号，过滤非法 traceId', () => {
    const ok = new HttpError(500, '服务暂时不可用', { traceId: 'trace-abc_1.2:3' })
    expect(safeErrorText(ok, '兜底')).toBe('服务暂时不可用（请求编号：trace-abc_1.2:3）')
    const bad = new HttpError(500, '服务暂时不可用', { traceId: 'bad trace <script>' })
    expect(safeErrorText(bad, '兜底')).toBe('服务暂时不可用')
    const untrustedMessage = new HttpError(500, 'ValueError: secret', { traceId: 'req-1' })
    expect(safeErrorText(untrustedMessage, '安全兜底')).toBe('安全兜底（请求编号：req-1）')
  })
})

function errors(value: unknown): HttpError {
  if (!(value instanceof HttpError)) throw new Error('expected HttpError')
  return value
}

describe('WP5 Retry-After 工具有界解析', () => {
  it('解析秒数与绝对时刻，并截断到上限；非限流错误返回 null', () => {
    expect(retryAfterDelayMs(new HttpError(429, 'x', { retryAfterSeconds: 12 }))).toBe(12000)
    expect(retryAfterDelayMs(new HttpError(503, 'x', { retryAfterSeconds: 99999 }))).toBe(
      RETRY_AFTER_MAX_MS,
    )
    const at = new Date(1_000_000 + 5000).toISOString()
    expect(retryAfterDelayMs({ status: 429, retryAfterAt: at }, { nowMs: 1_000_000 })).toBe(5000)
    expect(retryAfterDelayMs(new HttpError(400, 'bad', { retryAfterSeconds: 5 }))).toBeNull()
    expect(retryAfterDelayMs(new Error('plain'))).toBeNull()
  })
})

describe('WP5 图片懒加载增强', () => {
  it('补 loading/decoding 且不重复、不改已有属性与宽高', () => {
    const out = enhanceLazyImages(
      '<p><img src="a.png"><img src="b.png" width="10" height="20" loading="eager"></p>',
    )
    expect(out).toBe(
      '<p><img decoding="async" loading="lazy" src="a.png"><img decoding="async" src="b.png" width="10" height="20" loading="eager"></p>',
    )
    expect(enhanceLazyImages('<img loading="lazy" decoding="async" src="x">')).toBe(
      '<img loading="lazy" decoding="async" src="x">',
    )
  })

  it('属性引号内的 `>` 不提前截断标签，属性值里的 loading= 不误判为已有属性', () => {
    const quotedGt = '<img title="a > b" loading="eager" decoding="sync" src="x">'
    expect(enhanceLazyImages(quotedGt)).toBe(quotedGt)
    expect(enhanceLazyImages("<img title='a > b' src='x'>")).toBe(
      '<img decoding="async" loading="lazy" title=\'a > b\' src=\'x\'>',
    )
    expect(enhanceLazyImages('<img alt="loading=eager" src="x">')).toBe(
      '<img decoding="async" loading="lazy" alt="loading=eager" src="x">',
    )
    expect(enhanceLazyImages('<img data-loading="eager" decoding="sync" src="x">')).toBe(
      '<img loading="lazy" data-loading="eager" decoding="sync" src="x">',
    )
  })
})

describe('WP5 缓存 auth namespace 与 single-flight', () => {
  it('sources/industries/tags 缓存按 token 隔离，切换用户后重新请求', async () => {
    resetSourceCache()
    resetIndustryCache()
    resetTagCache()
    const get = vi.spyOn(http, 'get').mockImplementation(async (path: string) => {
      if (path === '/v1/sources')
        return {
          data: [{ source: 's1', count: 1, avg_confidence: 1, latest_published_at: null }],
        } as never
      if (path === '/v1/industries')
        return {
          data: [{ id: 'it', name: 'IT', description: '', keywords: [], article_count: 1 }],
        } as never
      return { data: [{ id: 't', name: 'T', group: 'g', keywords: [], article_count: 1 }] } as never
    })
    setAuthToken('token-a')
    await listSources()
    await listIndustries()
    await listTags()
    await listSources()
    await listIndustries()
    await listTags()
    expect(get).toHaveBeenCalledTimes(3)
    setAuthToken('token-b')
    await listSources()
    await listIndustries()
    await listTags()
    expect(get).toHaveBeenCalledTimes(6)
    setAuthToken('')
    await listSources()
    await listIndustries()
    await listTags()
    expect(get).toHaveBeenCalledTimes(9)
  })

  it('tags 并发请求 single-flight，只发一次底层请求', async () => {
    resetTagCache()
    let resolveFetch!: (value: { data: unknown[] }) => void
    const get = vi.spyOn(http, 'get').mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve
      }) as never,
    )
    const p1 = listTags()
    const p2 = listTags()
    expect(get).toHaveBeenCalledTimes(1)
    resolveFetch({ data: [{ id: 't', name: 'T', group: 'g', keywords: [], article_count: 1 }] })
    await expect(p1).resolves.toHaveLength(1)
    await expect(p2).resolves.toHaveLength(1)
  })
})
