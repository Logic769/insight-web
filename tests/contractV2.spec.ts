/**
 * WP9 共享契约 v2 测试：先校验 contract-v2 镜像 manifest，再消费 expectations.json。
 * 覆盖 errors / pagination / search / batch_delete / jobs / 历史单写。
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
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
  classifyRecovery,
  HttpError,
  parseErrorPayload,
  setAuthToken,
  statusToBusinessCode,
  http,
} from '@/api/http'
import { batchRemoveFavorites, normalizeBatchDeleteResponse, recordHistory } from '@/api/account'
import { listArticles } from '@/api/articles'
import { deriveJobViewState, normalizeJob, submitJob, type Job } from '@/api/jobs'

const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'contract-v2')
const AUTHORITY_DIR = join(
  process.cwd(),
  '..',
  'news',
  'docs',
  'implementation-reports',
  'wp9-contract-v2',
)

function sha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

/** 校验镜像目录与 manifest.sha256：缺文件、多文件、哈希不符都失败。 */
function verifyMirrorManifest(): string[] {
  const issues: string[] = []
  const manifestPath = join(FIXTURE_DIR, 'manifest.sha256')
  if (!existsSync(manifestPath)) return ['manifest.sha256 缺失']
  const manifestText = readFileSync(manifestPath, 'utf8')
  const entries = new Map<string, string>()
  for (const line of manifestText.split(/\r?\n/)) {
    if (!line.trim()) continue
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line)
    if (!match) {
      issues.push('manifest 行格式非法: ' + line)
      continue
    }
    entries.set(match[2]!, match[1]!)
  }
  const actualFiles = readdirSync(FIXTURE_DIR)
    .filter((name) => name !== 'manifest.sha256')
    .sort()
  for (const file of actualFiles) {
    if (!entries.has(file)) {
      issues.push('manifest 未覆盖文件: ' + file)
      continue
    }
    const actual = sha256(readFileSync(join(FIXTURE_DIR, file)))
    if (actual !== entries.get(file)) issues.push('哈希不符: ' + file)
  }
  for (const entry of entries.keys()) {
    if (!actualFiles.includes(entry)) issues.push('manifest 引用缺失文件: ' + entry)
  }
  return issues
}

interface ErrorExpectation {
  file: string
  http_status: number
  business_code: number | null
  machine_code: string | null
  display_message: string | null
  recovery_class: string
  retryable: boolean
  retry_after_seconds: number | null
  retry_after_at: string | null
  auto_retry_get: boolean
  legacy_top_level_present: boolean
  nested_error_present: boolean
}
interface PaginationExpectation {
  file: string
  meta_path: string
  data_path: string
  total_scope: string
  total: number
  count: number
  limit: number
  offset: number
  has_more: boolean
  as_of?: string
  expected_ids: string[]
}
interface SearchExpectation {
  file: string
  data_path: string
  mode: string
  semantic_status: string
  fallback_reason: string
  fallback_message: string
  truncated: boolean
  semantic_candidates_truncated: boolean
  total_scope: string
  has_more: boolean
  total: number
  count: number
  embedding_coverage: Record<string, unknown>
  semantic?: Record<string, unknown>
  retrieval_present?: string[]
}
interface BatchFixtureExpectation {
  file: string
  http_status: number
  headers: Record<string, string>
  idempotent_replay: boolean
  expected: {
    requested_count: number
    unique_count: number
    removed_count: number
    not_removed_count: number
    failed_count: number
    favorite_total: number
    meta_favorite_total: number
    meta_count: number
    result_statuses: string[]
    removed_article_ids: string[]
    not_removed_article_ids: string[]
  }
}
interface ExpectationFile {
  contract_version: string
  schema_version: number
  errors: ErrorExpectation[]
  pagination: PaginationExpectation[]
  responses: Array<{ file: string; data_path: string; assertions: Record<string, unknown> }>
  search: SearchExpectation[]
  batch_delete: {
    max_batch: number
    fixtures: BatchFixtureExpectation[]
    error_fixture: string
  }
  jobs: Array<{
    file: string
    endpoint: string
    http_status: number
    source_status: string
    expected_view_state: string
    expected_recovery: Record<string, unknown>
    expected_partial: boolean
    expected_degraded: boolean
    expected_error_category: string | null
    expected_retry_after_seconds: number | null
    expected_idempotent_replay?: boolean
  }>
}

const manifestIssues = verifyMirrorManifest()
// 先验 manifest，再消费 expectations.json；manifest 不一致时后续契约测试直接失败
const EXPECT: ExpectationFile = manifestIssues.length
  ? (null as unknown as ExpectationFile)
  : (JSON.parse(readFileSync(join(FIXTURE_DIR, 'expectations.json'), 'utf8')) as ExpectationFile)

function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as T
}
function resolvePath(root: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => {
    if (typeof value === 'object' && value !== null) {
      return (value as Record<string, unknown>)[key]
    }
    return undefined
  }, root)
}
function axiosErrorResponse(fixture: {
  http_status: number
  headers: Record<string, string>
  body: unknown
}) {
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
function okResponse(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return { status, statusText: status === 202 ? 'Accepted' : 'OK', headers, data }
}

afterEach(() => {
  requestMock.mockReset()
  setAuthToken('')
})

describe('contract-v2 镜像与 manifest', () => {
  it('先校验 manifest.sha256：47 个文件哈希全部一致且无多缺文件', () => {
    expect(manifestIssues).toEqual([])
    expect(EXPECT).not.toBeNull()
    expect(EXPECT.contract_version).toBe('2026-12-31.2')
    expect(EXPECT.schema_version).toBe(2)
  })

  it('权威目录存在时逐字节一致（本机校验；其他环境跳过外部目录比对）', () => {
    if (!existsSync(AUTHORITY_DIR)) return
    const authorityFiles = readdirSync(AUTHORITY_DIR).sort()
    const mirrorFiles = readdirSync(FIXTURE_DIR).sort()
    expect(mirrorFiles).toEqual(authorityFiles)
    for (const file of authorityFiles) {
      const expected = readFileSync(join(AUTHORITY_DIR, file))
      const actual = readFileSync(join(FIXTURE_DIR, file))
      expect(actual.equals(expected), file).toBe(true)
    }
  })
})

describe('contract-v2 errors：旧/新 envelope 解析与 recovery_class', () => {
  const NOW = Date.parse('2026-12-31T08:00:00.000Z')
  it('expectations.errors 覆盖全部错误 fixture', () => {
    expect(EXPECT.errors.length).toBe(21)
  })

  for (const c of EXPECT.errors) {
    it(`${c.file} 解析 code/machineCode/retry/recovery 与 fixture 一致`, () => {
      const fx = loadFixture<{
        http_status: number
        headers: Record<string, string>
        body: unknown
      }>(c.file)
      expect(fx.http_status).toBe(c.http_status)
      const body = fx.body as Record<string, unknown>
      expect(Boolean(body && typeof body.code === 'number' && 'data' in body)).toBe(
        c.legacy_top_level_present,
      )
      expect(Boolean(body && typeof body.error === 'object' && body.error !== null)).toBe(
        c.nested_error_present,
      )

      const parsed = parseErrorPayload(fx.body, fx.http_status, {
        headers: fx.headers,
        nowMs: NOW,
      })
      if (c.business_code !== null) expect(parsed.code).toBe(c.business_code)
      else expect(parsed.code).toBe(statusToBusinessCode(c.http_status))
      expect(parsed.machineCode || null).toBe(c.machine_code)
      if (c.display_message !== null) expect(parsed.message).toBe(c.display_message)
      else expect(parsed.message.length).toBeGreaterThan(0)
      expect(parsed.retryable).toBe(c.retryable)
      expect(parsed.retryAfterSeconds ?? null).toBe(c.retry_after_seconds)
      expect(parsed.retryAfterAt ?? null).toBe(c.retry_after_at)
      expect(parsed.recoveryClass).toBe(c.recovery_class)
      expect(classifyRecovery(parsed)).toBe(c.recovery_class)

      const err = new HttpError(fx.http_status, parsed.message, {
        code: parsed.code,
        machineCode: parsed.machineCode,
        details: parsed.details,
        retryable: parsed.retryable,
        retryAfterSeconds: parsed.retryAfterSeconds,
        retryAfterAt: parsed.retryAfterAt,
      })
      expect(err.recoveryClass).toBe(c.recovery_class)
      expect(err.retryable).toBe(c.retryable)
      expect(err.retryAfterSeconds ?? null).toBe(c.retry_after_seconds)
    })
  }

  it('auto_retry_get=false 的错误（含 503 retryable=false / 429 无 Retry-After）绝不自动重试', async () => {
    for (const c of EXPECT.errors) {
      if (c.auto_retry_get || c.http_status < 400) continue
      const fx = loadFixture<{
        http_status: number
        headers: Record<string, string>
        body: unknown
      }>(c.file)
      requestMock.mockReset()
      requestMock.mockRejectedValue(axiosErrorResponse(fx))
      await expect(
        http.get('/v1/contract', { retries: 2, retryBaseDelayMs: 0, retryMaxDelayMs: 1 }),
      ).rejects.toMatchObject({ status: c.http_status, recoveryClass: c.recovery_class })
      expect(requestMock).toHaveBeenCalledTimes(1)
    }
  })

  it('HTTP 200 业务码（40402/40904/42203 等）与 405/413 也正确归类 recovery_class', () => {
    expect(classifyRecovery({ status: 200, code: 40402 })).toBe('not_found')
    expect(classifyRecovery({ status: 200, code: 40904 })).toBe('conflict')
    expect(classifyRecovery({ status: 200, code: 42203 })).toBe('validation')
    expect(
      classifyRecovery({ status: 200, code: 42901, retryable: true, retryAfterSeconds: 2 }),
    ).toBe('retry_wait')
    expect(classifyRecovery({ status: 200, code: 42901, retryable: false })).toBe('retry_later')
    expect(classifyRecovery({ status: 405 })).toBe('validation')
    expect(classifyRecovery({ status: 413 })).toBe('validation')
    expect(classifyRecovery({ status: 200, code: 0 })).toBe('none')

    const old200 = parseErrorPayload(
      { code: 40904, msg: '幂等键已用于不同的请求', data: null },
      200,
    )
    expect(old200.recoveryClass).toBe('conflict')
    expect(old200.status).toBe(200)
    const old200NotFound = parseErrorPayload({ code: 40402, msg: '没有清单', data: null }, 200)
    expect(old200NotFound.recoveryClass).toBe('not_found')
    const old200Validation = parseErrorPayload({ code: 42203, msg: '批量超限', data: null }, 200)
    expect(old200Validation.recoveryClass).toBe('validation')
  })

  it('Retry-After 头与响应体冲突时头优先', () => {
    const headerWins = parseErrorPayload(
      {
        code: 42901,
        msg: '稍后再试',
        error: { code: 'too_many_jobs', retryable: true, retry_after_seconds: 30 },
      },
      429,
      { headers: { 'Retry-After': '2' }, nowMs: NOW },
    )
    expect(headerWins.retryAfterSeconds).toBe(2)
    const headerWins2 = parseErrorPayload(
      {
        code: 50301,
        msg: '暂停',
        error: { code: 'llm_paused', retryable: true, retry_after_seconds: 1 },
      },
      503,
      { headers: { 'retry-after': '12' }, nowMs: NOW },
    )
    expect(headerWins2.retryAfterSeconds).toBe(12)
  })

  it('auto_retry_get=true 的错误走真实 GET 重试循环（429/500/503 Retry-After）', async () => {
    vi.useFakeTimers()
    try {
      const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5)
      requestMock.mockReset()
      const fx429 = loadFixture<{
        http_status: number
        headers: Record<string, string>
        body: unknown
      }>('error-429-retry-after.json')
      requestMock
        .mockRejectedValueOnce(axiosErrorResponse(fx429))
        .mockResolvedValueOnce(okResponse({ code: 0, msg: 'ok', data: [] }))
      const p429 = http.get('/v1/contract', { retries: 2, retryMaxDelayMs: 5000 })
      const done429 = vi.fn()
      void p429.then(done429, done429)
      await vi.advanceTimersByTimeAsync(1999)
      expect(requestMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await expect(p429).resolves.toEqual({ data: [], meta: undefined })
      expect(requestMock).toHaveBeenCalledTimes(2)

      requestMock.mockReset()
      const fx500 = loadFixture<{
        http_status: number
        headers: Record<string, string>
        body: unknown
      }>('error-500.json')
      requestMock.mockRejectedValue(axiosErrorResponse(fx500))
      const p500 = http.get('/v1/contract', {
        retries: 2,
        retryBaseDelayMs: 100,
        retryMaxDelayMs: 2000,
      })
      const done500 = vi.fn()
      void p500.then(done500, done500)
      await vi.advanceTimersByTimeAsync(100)
      expect(requestMock).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(200)
      await expect(p500).rejects.toBeInstanceOf(HttpError)
      expect(requestMock).toHaveBeenCalledTimes(3)

      requestMock.mockReset()
      const fx503 = loadFixture<{
        http_status: number
        headers: Record<string, string>
        body: unknown
      }>('error-503-retry-after.json')
      requestMock
        .mockRejectedValueOnce(axiosErrorResponse(fx503))
        .mockResolvedValueOnce(okResponse({ code: 0, msg: 'ok', data: [] }))
      const p503 = http.get('/v1/contract', {
        retries: 1,
        retryMaxDelayMs: 70_000,
      })
      const done503 = vi.fn()
      void p503.then(done503, done503)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(requestMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      await expect(p503).resolves.toEqual({ data: [], meta: undefined })
      expect(requestMock).toHaveBeenCalledTimes(2)
      randomSpy.mockRestore()
      vi.useRealTimers()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('contract-v2 pagination / responses / search', () => {
  it('非 JSON 413（Nginx HTML）映射为安全 validation 错误，不展示 HTML 且不自动重试', async () => {
    const html =
      '<html><head><title>413 Request Entity Too Large</title></head><body>nginx</body></html>'
    const parsed = parseErrorPayload(html, 413, { statusText: 'Request Entity Too Large' })
    expect(parsed.status).toBe(413)
    expect(parsed.code).toBe(41301)
    expect(parsed.message).toBe('请求内容过大，请减少内容或分批后重试')
    expect(parsed.message).not.toContain('<')
    expect(parsed.message).not.toContain('413 Request')
    expect(parsed.retryable).toBe(false)
    expect(parsed.recoveryClass).toBe('validation')
    expect(classifyRecovery(parsed)).toBe('validation')

    requestMock.mockReset()
    requestMock.mockRejectedValue(
      axiosErrorResponse({
        http_status: 413,
        headers: { 'Content-Type': 'text/html' },
        body: html,
      }),
    )
    let caught: unknown
    try {
      await http.get('/v1/contract', { retries: 2, retryBaseDelayMs: 0, retryMaxDelayMs: 1 })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(HttpError)
    const err = caught as HttpError
    expect(err.status).toBe(413)
    expect(err.code).toBe(41301)
    expect(err.retryable).toBe(false)
    expect(err.recoveryClass).toBe('validation')
    expect(err.message).toContain('请求内容过大')
    expect(err.message).not.toContain('<')
    expect(err.message).not.toContain('nginx')
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('API 统一 JSON 413（payload_too_large）保留业务消息/机器码并归 validation', () => {
    const parsed = parseErrorPayload(
      {
        code: 41301,
        msg: '请求体超过 8 MiB 上限',
        data: null,
        error: {
          code: 'payload_too_large',
          status: 413,
          message: '请求体超过 8 MiB 上限',
          retryable: false,
        },
      },
      413,
    )
    expect(parsed.code).toBe(41301)
    expect(parsed.machineCode).toBe('payload_too_large')
    expect(parsed.message).toBe('请求体超过 8 MiB 上限')
    expect(parsed.retryable).toBe(false)
    expect(parsed.recoveryClass).toBe('validation')
  })

  it('listArticles 解包时透传 v2 分页 meta（total_scope/count/has_more）', async () => {
    requestMock.mockResolvedValueOnce(okResponse(loadFixture('articles-list.json')))
    const page = await listArticles()
    expect(page.total).toBe(2)
    expect(page.totalScope).toBe('exact')
    expect(page.count).toBe(2)
    expect(page.hasMore).toBe(false)
  })

  for (const p of EXPECT.pagination) {
    it(`${p.file} 分页 meta 与 total_scope/count/has_more 一致`, () => {
      const body = loadFixture<Record<string, unknown>>(p.file)
      const meta = resolvePath(body, p.meta_path) as Record<string, unknown>
      const data = resolvePath(body, p.data_path) as Array<Record<string, unknown>>
      expect(meta.total_scope).toBe(p.total_scope)
      expect(meta.total).toBe(p.total)
      expect(meta.count).toBe(p.count)
      expect(meta.limit).toBe(p.limit)
      expect(meta.offset).toBe(p.offset)
      expect(meta.has_more).toBe(p.has_more)
      if (p.as_of) expect(meta.as_of).toBe(p.as_of)
      expect(data.map((item) => item.article_id)).toEqual(p.expected_ids)
      expect(meta.has_more).toBe(p.offset + p.count < p.total)
    })
  }

  for (const r of EXPECT.responses) {
    it(`${r.file} 详情与历史单写 owner 断言`, () => {
      const body = loadFixture<Record<string, unknown>>(r.file)
      const data = resolvePath(body, r.data_path) as Record<string, unknown>
      expect(data.article_id).toBe(r.assertions.article_id)
      expect(data.is_favorite).toBe(r.assertions.is_favorite)
      expect(typeof data.content === 'string' && (data.content as string).length > 0).toBe(
        r.assertions.content_present,
      )
      expect(r.assertions.history_owner).toBe('server_detail_get')
      expect(r.assertions.client_must_not_extra_post_history).toBe(true)
    })
  }

  for (const s of EXPECT.search) {
    it(`${s.file} 搜索结果语义/回退/截断字段与 expectations 一致`, () => {
      const body = loadFixture<Record<string, unknown>>(s.file)
      const data = resolvePath(body, s.data_path) as Record<string, unknown>
      expect(data.mode).toBe(s.mode)
      expect(data.semantic_status).toBe(s.semantic_status)
      expect(data.fallback_reason).toBe(s.fallback_reason)
      expect(data.fallback_message).toBe(s.fallback_message)
      expect(data.truncated).toBe(s.truncated)
      expect(data.semantic_candidates_truncated).toBe(s.semantic_candidates_truncated)
      expect(data.total_scope).toBe(s.total_scope)
      expect(data.has_more).toBe(s.has_more)
      expect(data.total).toBe(s.total)
      expect(data.count).toBe(s.count)
      const coverage = data.embedding_coverage as Record<string, unknown>
      for (const [key, value] of Object.entries(s.embedding_coverage)) {
        expect(coverage[key], `embedding_coverage.${key}`).toBe(value)
      }
      for (const [key, value] of Object.entries(s.semantic ?? {})) {
        expect((data.semantic as Record<string, unknown>)[key], `semantic.${key}`).toBe(value)
      }
      const groups = (data.groups ?? []) as Array<{ items: Array<Record<string, unknown>> }>
      const items = groups.flatMap((group) => group.items ?? [])
      if (s.retrieval_present) {
        const retrieval = [...new Set(items.map((item) => String(item.retrieval)))].sort()
        expect(retrieval).toEqual([...s.retrieval_present].sort())
      }
      if (s.semantic_status === 'fallback') {
        expect(String(data.fallback_reason)).toMatch(/^[a-z_]+$/)
        expect(String(data.fallback_message).toLowerCase()).not.toContain('traceback')
      }
      const safeFallbackReasons = [
        '',
        'embedding_backend_disabled',
        'local_model_unavailable',
        'embeddings_missing',
        'hybrid_rerank_unavailable',
        'semantic_unavailable',
        'semantic_error',
      ]
      expect(safeFallbackReasons).toContain(String(data.fallback_reason))
    })
  }
})

describe('contract-v2 batch_delete 响应与客户端动作', () => {
  for (const f of EXPECT.batch_delete.fixtures) {
    it(`${f.file} 计数恒等式与仅 removed===true 可移除`, () => {
      const body = loadFixture<{ data: Record<string, unknown>; meta: Record<string, unknown> }>(
        f.file,
      )
      const data = body.data
      const normalized = normalizeBatchDeleteResponse(data)
      const e = f.expected
      expect(normalized.requested_count).toBe(e.requested_count)
      expect(normalized.unique_count).toBe(e.unique_count)
      expect(normalized.removed_count).toBe(e.removed_count)
      expect(normalized.not_removed_count).toBe(e.not_removed_count)
      expect(normalized.failed_count).toBe(e.failed_count)
      expect(normalized.favorite_total).toBe(e.favorite_total)
      expect(normalized.idempotent_replay).toBe(f.idempotent_replay)
      expect(normalized.results.map((item) => item.status)).toEqual(e.result_statuses)
      expect(
        normalized.results.filter((item) => item.removed).map((item) => item.article_id),
      ).toEqual(e.removed_article_ids)
      expect(
        normalized.results.filter((item) => !item.removed).map((item) => item.article_id),
      ).toEqual(e.not_removed_article_ids)
      expect(normalized.removed_count + normalized.not_removed_count).toBe(normalized.unique_count)
      expect(normalized.results.reduce((sum, item) => sum + item.removed_count, 0)).toBe(
        normalized.removed_count,
      )
      expect(normalized.results.length).toBe(normalized.unique_count)
      expect(body.meta.favorite_total).toBe(e.meta_favorite_total)
      expect(body.meta.count).toBe(e.meta_count)
    })
  }

  it('batchRemoveFavorites 发送 POST + Idempotency-Key，处理 replay 与 503 retryable', async () => {
    const success = EXPECT.batch_delete.fixtures[0]!
    const successBody = loadFixture<Record<string, unknown>>(success.file)
    const ids = ['demo-art-0001', 'demo-art-0002', 'not a valid id!!', 'demo-art-0001']
    requestMock.mockResolvedValueOnce(okResponse(successBody, 200, success.headers))
    const result = await batchRemoveFavorites(ids, { idempotencyKey: 'synthetic-key-1' })
    expect(result.removed_count).toBe(1)
    expect(result.favorite_total).toBe(4)
    expect(result.results.filter((item) => item.removed).map((item) => item.article_id)).toEqual([
      'demo-art-0001',
    ])
    const call = requestMock.mock.calls[0]![0] as {
      method: string
      url: string
      data: unknown
      headers: Record<string, string>
    }
    expect(call.method).toBe('POST')
    expect(call.url).toBe('/v1/me/favorites/batch-delete')
    expect(call.headers['Idempotency-Key']).toBe('synthetic-key-1')
    expect(call.data).toEqual({ article_ids: ids })

    const replay = EXPECT.batch_delete.fixtures[1]!
    const replayBody = loadFixture<Record<string, unknown>>(replay.file)
    requestMock.mockReset()
    requestMock.mockResolvedValueOnce(okResponse(replayBody, 200, replay.headers))
    const replayed = await batchRemoveFavorites(ids, { idempotencyKey: 'synthetic-key-1' })
    expect(replayed.idempotent_replay).toBe(true)
    expect(replayed.removed_count).toBe(1)
    expect(replayed.results).toEqual(result.results)

    requestMock.mockReset()
    requestMock.mockRejectedValue(axiosErrorResponse(loadFixture('batch-delete-error-503.json')))
    await expect(
      batchRemoveFavorites(ids, { idempotencyKey: 'synthetic-key-2' }),
    ).rejects.toMatchObject({
      status: 503,
      machineCode: 'db_busy',
      retryable: true,
      retryAfterSeconds: 1,
      recoveryClass: 'retry_wait',
    })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('409 idempotency_key_conflict 不自动重试且分类为 conflict', async () => {
    const fx = loadFixture<{ http_status: number; headers: Record<string, string>; body: unknown }>(
      'error-409-idempotency-conflict.json',
    )
    requestMock.mockRejectedValue(axiosErrorResponse(fx))
    await expect(
      batchRemoveFavorites(['demo-art-0001', 'demo-art-0002'], { idempotencyKey: 'k-409' }),
    ).rejects.toMatchObject({
      status: 409,
      machineCode: 'idempotency_key_conflict',
      retryable: false,
      recoveryClass: 'conflict',
    })
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  it('批删端点 404/405 灰度回退逐条 DELETE：仅 removed===true 计为删除', async () => {
    for (const status of [404, 405]) {
      requestMock.mockReset()
      requestMock
        .mockRejectedValueOnce(
          axiosErrorResponse({
            http_status: status,
            headers: {},
            body: { code: status === 404 ? 40400 : 40501, msg: '未部署', data: null },
          }),
        )
        .mockResolvedValueOnce(
          okResponse({ code: 0, msg: 'ok', data: { article_id: 'a1', removed: true } }),
        )
        .mockResolvedValueOnce(
          okResponse({ code: 0, msg: 'ok', data: { article_id: 'a2', removed: false } }),
        )
        .mockResolvedValueOnce(okResponse({ code: 0, msg: 'ok', data: {} }))
      const result = await batchRemoveFavorites(['a1', 'a2', 'a3'], {
        idempotencyKey: 'fallback-key',
      })
      expect(result.removed_count).toBe(1)
      expect(result.results.map((item) => item.removed)).toEqual([true, false, false])
      expect(result.results[1]!.status).toBe('already_absent')
      // 空响应/缺 removed 字段：不擅自归 already_absent/not_favorited，也不猜测成功
      expect(result.results[2]!.status).toBe('failed')
      expect(result.results[2]!.code).toBe('unconfirmed_remove')
      expect(result.results[2]!.retryable).toBe(true)
      expect(result.favorite_total).toBeUndefined()
      const methods = requestMock.mock.calls.map(
        (call) => (call[0] as { method: string; url: string }).method,
      )
      expect(methods).toEqual(['POST', 'DELETE', 'DELETE', 'DELETE'])
      expect((requestMock.mock.calls[0]![0] as { url: string }).url).toBe(
        '/v1/me/favorites/batch-delete',
      )
    }
  })

  it('超过 100 条按 <=100 分块，每块独立 Idempotency-Key', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => 'art-' + index)
    requestMock.mockImplementation((config: { data: { article_ids: string[] } }) => {
      const chunk = config.data.article_ids
      return Promise.resolve(
        okResponse({
          code: 0,
          msg: 'ok',
          data: {
            requested_count: chunk.length,
            unique_count: chunk.length,
            removed_count: chunk.length,
            not_removed_count: 0,
            failed_count: 0,
            favorite_total: 5,
            idempotent_replay: false,
            results: chunk.map((id) => ({
              article_id: id,
              status: 'removed',
              removed: true,
              removed_count: 1,
              code: null,
              retryable: false,
            })),
          },
        }),
      )
    })
    const result = await batchRemoveFavorites(ids)
    expect(requestMock).toHaveBeenCalledTimes(2)
    expect(
      (requestMock.mock.calls[0]![0] as { data: { article_ids: string[] } }).data.article_ids
        .length,
    ).toBe(100)
    expect(
      (requestMock.mock.calls[1]![0] as { data: { article_ids: string[] } }).data.article_ids
        .length,
    ).toBe(1)
    const key1 = (requestMock.mock.calls[0]![0] as { headers: Record<string, string> }).headers[
      'Idempotency-Key'
    ]
    const key2 = (requestMock.mock.calls[1]![0] as { headers: Record<string, string> }).headers[
      'Idempotency-Key'
    ]
    expect(key1).toBeTruthy()
    expect(key2).toBeTruthy()
    expect(key1).not.toBe(key2)
    expect(result.removed_count).toBe(101)
    expect(result.unique_count).toBe(101)
    expect(result.results.length).toBe(101)
    expect(result.favorite_total).toBe(5)
  })

  it('>100 分块时后续块失败：保留前面成功块结果并暴露失败块上下文', async () => {
    const ids = Array.from({ length: 101 }, (_, index) => 'art-' + index)
    let callIndex = 0
    requestMock.mockImplementation((config: { data: { article_ids: string[] } }) => {
      callIndex += 1
      if (callIndex === 1) {
        const chunk = config.data.article_ids
        return Promise.resolve(
          okResponse({
            code: 0,
            msg: 'ok',
            data: {
              requested_count: chunk.length,
              unique_count: chunk.length,
              removed_count: chunk.length,
              not_removed_count: 0,
              failed_count: 0,
              favorite_total: 1,
              idempotent_replay: false,
              results: chunk.map((id) => ({
                article_id: id,
                status: 'removed',
                removed: true,
                removed_count: 1,
                code: null,
                retryable: false,
              })),
            },
          }),
        )
      }
      return Promise.reject(axiosErrorResponse(loadFixture('error-503-retry-after.json')))
    })
    const result = await batchRemoveFavorites(ids)
    expect(requestMock).toHaveBeenCalledTimes(2)
    expect(result.removed_count).toBe(100)
    expect(result.results.filter((item) => item.removed)).toHaveLength(100)
    expect(result.results.filter((item) => item.status === 'failed')).toHaveLength(1)
    expect(result.favorite_total).toBe(1)
    expect(result.chunk_failures).toHaveLength(1)
    expect(result.chunk_failures![0]!.article_ids).toEqual(['art-100'])
    expect(result.chunk_failures![0]!.retryable).toBe(true)
    expect(result.chunk_failures![0]!.idempotency_key).toBeTruthy()
    const key2 = (requestMock.mock.calls[1]![0] as { headers: Record<string, string> }).headers[
      'Idempotency-Key'
    ]
    expect(result.chunk_failures![0]!.idempotency_key).toBe(key2)
  })

  it('响应缺少 results/字段不崩溃、不猜测成功', () => {
    const normalized = normalizeBatchDeleteResponse({ removed_count: 1 })
    expect(normalized.results).toEqual([])
    expect(normalized.idempotent_replay).toBe(false)
    expect(normalized.results.filter((item) => item.removed)).toEqual([])
    const weird = normalizeBatchDeleteResponse({
      results: [{ article_id: 'x', status: 'mystery', removed: 'yes', removed_count: 'bad' }],
    })
    expect(weird.results[0]!).toMatchObject({
      article_id: 'x',
      status: 'mystery',
      removed: false,
      removed_count: 0,
      retryable: false,
    })
  })
})

describe('contract-v2 jobs：view_state 派生、recovery 字段与幂等重放', () => {
  for (const j of EXPECT.jobs) {
    it(`${j.file} -> view_state=${j.expected_view_state}（source_status 不变）`, () => {
      const body = loadFixture<{ data: Record<string, unknown> }>(j.file)
      const raw = body.data
      expect(raw.status).toBe(j.source_status)
      const job = normalizeJob(raw)
      expect(deriveJobViewState(job)).toBe(j.expected_view_state)
      expect(job.partial).toBe(j.expected_partial)
      expect(job.degraded).toBe(j.expected_degraded)
      expect(job.error_category ?? null).toBe(j.expected_error_category)
      expect(job.retry_after_seconds ?? null).toBe(j.expected_retry_after_seconds)
      for (const [key, value] of Object.entries(j.expected_recovery)) {
        expect((job.recovery as Record<string, unknown> | null)?.[key], `recovery.${key}`).toBe(
          value,
        )
      }
      if (j.expected_idempotent_replay !== undefined) {
        expect(job.idempotent_replay).toBe(j.expected_idempotent_replay)
      }
    })
  }

  it('停止轮询/未知状态不伪造 cancelled；未知 status 返回 unknown', () => {
    const queued = normalizeJob(loadFixture<{ data: unknown }>('jobs-queued.json').data)
    expect(deriveJobViewState({ ...queued, status: 'running' })).toBe('running')
    expect(deriveJobViewState({ ...queued, status: 'queued' })).toBe('queued')
    expect(deriveJobViewState({ ...queued, status: 'weird' as Job['status'] })).toBe('unknown')
    expect(deriveJobViewState(null)).toBe('unknown')
  })

  it('submitJob 透传 Idempotency-Key 并保留 idempotent_replay 标记（202 非终态）', async () => {
    const accepted = loadFixture<{ data: Record<string, unknown> }>('jobs-submit-accepted.json')
    const replay = loadFixture<{ data: Record<string, unknown> }>('jobs-submit-replay.json')
    requestMock.mockResolvedValueOnce(okResponse(accepted, 202))
    const first = await submitJob(
      { limit: 10, force: false },
      { idempotencyKey: 'synthetic-job-key-0001' },
    )
    expect(first.idempotent_replay).toBe(false)
    expect(deriveJobViewState(first)).toBe('queued')
    requestMock.mockResolvedValueOnce(okResponse(replay, 202, { 'Idempotent-Replayed': 'true' }))
    const second = await submitJob(
      { limit: 10, force: false },
      { idempotencyKey: 'synthetic-job-key-0001' },
    )
    expect(second.idempotent_replay).toBe(true)
    expect(second.id).toBe(first.id)
    const calls = requestMock.mock.calls.map(
      (call) => (call[0] as { headers: Record<string, string> }).headers['Idempotency-Key'],
    )
    expect(calls).toEqual(['synthetic-job-key-0001', 'synthetic-job-key-0001'])
  })
})

describe('contract-v2 历史写入单一 owner', () => {
  it('Web 正常详情流程只 GET，不额外 POST /v1/me/history', () => {
    const articleView = readFileSync(join(process.cwd(), 'src', 'views', 'ArticleView.vue'), 'utf8')
    expect(articleView).not.toContain('recordHistory')
    expect(articleView).not.toContain('/v1/me/history')
    const accountSource = readFileSync(join(process.cwd(), 'src', 'api', 'account.ts'), 'utf8')
    expect(accountSource).toContain("post<void>(\n    '/v1/me/history'")
  })

  it('兼容回补入口 POST /v1/me/history 仍可用且不重试', async () => {
    requestMock.mockRejectedValue(axiosErrorResponse(loadFixture('error-503-retry-after.json')))
    await expect(recordHistory('demo-art-0001')).rejects.toMatchObject({ status: 503 })
    expect(requestMock).toHaveBeenCalledTimes(1)
    const config = requestMock.mock.calls[0]![0] as {
      method: string
      url: string
    }
    expect(config.method).toBe('POST')
    expect(config.url).toBe('/v1/me/history')
  })
})
