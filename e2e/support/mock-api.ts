import type { Page, Route } from '@playwright/test'
import { contract } from './contract'
import {
  CATEGORIES,
  CATEGORY_STATS,
  INDUSTRIES,
  SOURCES,
  TAGS,
  articleItems,
  searchPayload,
  userForAuthorization,
  USER_A,
  USER_B,
  USER_TEMP,
  ADMIN,
} from './data'

export interface MockResponse {
  status?: number
  /** JSON body (wrapped with content-type application/json) */
  body?: unknown
  /** Raw text body; when set, takes precedence over body */
  rawBody?: string
  contentType?: string
  headers?: Record<string, string>
  delayMs?: number
  abort?: 'failed' | 'connectionrefused' | 'timedout' | 'aborted' | 'accessdenied'
}

export type MockMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | '*'
export type MockHandler = (call: ApiCall) => MockResponse | Promise<MockResponse>

export interface ApiCall {
  method: string
  path: string
  url: URL
  headers: Record<string, string>
  authorization: string
  rawBody: string
  body: unknown
  query: URLSearchParams
}

export interface ApiRequestRecord {
  method: string
  path: string
  url: string
  headers: Record<string, string>
  authorization: string
  rawBody: string
  body: unknown
  query: Record<string, string[]>
  status: number
  unmatched: boolean
  /** Node-side timestamp when the mock received this request (for retry/wait assertions). */
  receivedAt: number
}

interface RouteEntry {
  method: MockMethod
  match: RegExp
  handler: MockHandler
}

export interface ErrorEnvelopeOptions {
  code?: number
  details?: unknown
  error?: Record<string, unknown>
  headers?: Record<string, string>
}

const STATUS_CODE: Record<number, number> = {
  400: 40001,
  401: 40101,
  403: 40301,
  404: 40400,
  409: 40901,
  422: 42201,
  423: 42301,
  429: 42901,
  500: 50001,
  503: 50301,
}

export function ok(data: unknown, meta?: Record<string, unknown>): Record<string, unknown> {
  return { code: 0, msg: 'ok', data, ...(meta ? { meta } : {}) }
}

export function json(data: unknown, meta?: Record<string, unknown>): MockResponse {
  // 分页列表 mock 默认显式 exact 口径（旧测试数据只写 total/count/limit/offset）
  const scopedMeta = meta ? { total_scope: 'exact', ...meta } : meta
  return { status: 200, body: ok(data, scopedMeta) }
}

export function errorResponse(
  status: number,
  msg: string,
  options: ErrorEnvelopeOptions = {},
): MockResponse {
  const body: Record<string, unknown> = {
    code: options.code ?? STATUS_CODE[status] ?? 50001,
    msg,
    data: null,
  }
  if (options.details !== undefined) body.details = options.details
  if (options.error) body.error = options.error
  return {
    status,
    body,
    ...(options.headers ? { headers: options.headers } : {}),
  }
}

/** Take a shared contract error fixture and return it as a MockResponse. */
export function contractError(name: string): MockResponse {
  const fixture = contract(name)
  return {
    status: fixture.http_status,
    headers: fixture.headers,
    body: fixture.body,
  }
}

export function contractOk(name: string): MockResponse {
  const fixture = contract(name) as unknown as {
    http_status?: number
    headers?: Record<string, string>
    body?: unknown
  }
  // Success fixtures are the envelope itself; error fixtures wrap it in {http_status, headers, body}.
  if (fixture.body !== undefined) {
    return {
      status: fixture.http_status ?? 200,
      headers: fixture.headers ?? {},
      body: fixture.body,
    }
  }
  return { status: 200, headers: {}, body: fixture }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class MockApi {
  readonly requests: ApiRequestRecord[] = []
  readonly externalRequests: string[] = []
  private routes: RouteEntry[] = []
  private installed = false

  constructor(private readonly page: Page) {}

  async install(): Promise<this> {
    if (this.installed) return this
    this.installed = true
    this.installDefaults()
    const port = process.env.E2E_PORT ?? '4317'
    const appOrigin = `(?:127\\.0\\.0\\.1|localhost):${port}`
    // API mock is limited to the E2E Vite origin (127.0.0.1/localhost:port). Every
    // /api/** path on that origin (not just /api/v1/**) is handled here; unmatched paths
    // are answered with 599 + unmatched flag and never forwarded to the Vite proxy.
    await this.page.route(new RegExp(`^https?://${appOrigin}/api(?:/|$)`, 'i'), async (route) => {
      await this.handleApiRoute(route)
    })
    // External blocker registered LAST so Playwright evaluates it FIRST: any http(s)
    // request whose origin is not the E2E Vite origin (external internet, other loopback
    // ports/services, including external /api/** URLs) is recorded in externalRequests
    // and aborted, so it can never hit the API mock or a real service.
    await this.page.route(
      new RegExp(`^https?://(?!(?:${appOrigin})(?:/|$))`, 'i'),
      async (route) => {
        this.externalRequests.push(route.request().url())
        await route.abort('failed').catch(() => undefined)
      },
    )
    return this
  }

  /** Register a handler; later registrations take precedence over earlier ones. */
  on(method: MockMethod, match: RegExp | string, handler: MockHandler): this {
    const pattern =
      typeof match === 'string'
        ? new RegExp(`^${match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)
        : match
    this.routes.unshift({ method, match: pattern, handler })
    return this
  }

  onGet(match: RegExp | string, handler: MockHandler): this {
    return this.on('GET', match, handler)
  }

  onPost(match: RegExp | string, handler: MockHandler): this {
    return this.on('POST', match, handler)
  }

  calls(method: string, match?: RegExp | string): ApiRequestRecord[] {
    const pattern = typeof match === 'string' ? new RegExp(match) : match
    return this.requests.filter(
      (item) =>
        (method === '*' || item.method === method.toUpperCase()) &&
        (!pattern || pattern.test(item.path)),
    )
  }

  count(method: string, match?: RegExp | string): number {
    return this.calls(method, match).length
  }

  last(method: string, match?: RegExp | string): ApiRequestRecord | undefined {
    const list = this.calls(method, match)
    return list[list.length - 1]
  }

  private async handleApiRoute(route: Route): Promise<void> {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method().toUpperCase()
    const headers = request.headers()
    const rawBody = request.postData() ?? ''
    let body: unknown = null
    if (rawBody) {
      try {
        body = JSON.parse(rawBody)
      } catch {
        body = rawBody
      }
    }
    const query: Record<string, string[]> = {}
    url.searchParams.forEach((value, key) => {
      if (!query[key]) query[key] = []
      query[key].push(value)
    })
    const call: ApiCall = {
      method,
      path: url.pathname,
      url,
      headers,
      authorization: headers.authorization ?? '',
      rawBody,
      body,
      query: url.searchParams,
    }
    const record: ApiRequestRecord = {
      method,
      path: url.pathname,
      url: url.toString(),
      headers,
      authorization: headers.authorization ?? '',
      rawBody,
      body,
      query,
      status: 0,
      unmatched: false,
      receivedAt: Date.now(),
    }
    this.requests.push(record)

    const entry = this.routes.find(
      (item) => (item.method === '*' || item.method === method) && item.match.test(url.pathname),
    )
    let response: MockResponse
    if (!entry) {
      record.unmatched = true
      response = {
        status: 599,
        body: { code: 59900, msg: `E2E unmocked request: ${method} ${url.pathname}`, data: null },
      }
    } else {
      try {
        response = await entry.handler(call)
      } catch (error) {
        record.unmatched = true
        response = {
          status: 598,
          body: {
            code: 59800,
            msg: `E2E mock handler failed: ${error instanceof Error ? error.message : String(error)}`,
            data: null,
          },
        }
      }
    }
    record.status = response.status ?? 200
    if (response.delayMs) await sleep(response.delayMs)
    try {
      if (response.abort) {
        await route.abort(response.abort)
        return
      }
      const contentType = response.contentType ?? 'application/json'
      const responseBody =
        response.rawBody !== undefined
          ? response.rawBody
          : response.body === undefined
            ? ''
            : JSON.stringify(response.body)
      await route.fulfill({
        status: response.status ?? 200,
        headers: {
          'content-type': contentType,
          ...(response.headers ?? {}),
        },
        body: responseBody,
      })
    } catch {
      // The page may have navigated away / aborted the request while the mock was delayed.
    }
  }

  private installDefaults(): void {
    this.on('*', /^\/api\/v1\/auth\/logout$/, () => ({ status: 200, body: ok(null) }))
    this.onGet(/^\/api\/v1\/auth\/me$/, (call) => {
      const user = userForAuthorization(call.authorization)
      if (user) return json(user)
      return {
        status: 401,
        headers: { 'www-authenticate': 'Bearer' },
        body: { code: 40101, msg: '未登录或登录已过期', data: null },
      }
    })
    this.onGet(/^\/api\/v1\/notifications$/, () => json([], { total: 0, unread: 0, limit: 10 }))
    this.onPost(/^\/api\/v1\/notifications\/[^/]+\/read$/, (call) => {
      const id = Number(call.path.split('/').slice(-2)[0])
      return json({ id: Number.isFinite(id) ? id : 0, read: true, read_at: '2026-12-30T03:00:00Z' })
    })
    this.onPost(/^\/api\/v1\/notifications\/read-all$/, () => json({ updated: 0, unread: 0 }))
    this.onGet(/^\/api\/v1\/tags$/, () => json(TAGS))
    this.onGet(/^\/api\/v1\/sources$/, () => json(SOURCES))
    this.onGet(/^\/api\/v1\/industries$/, () => json(INDUSTRIES, { total: INDUSTRIES.length }))
    this.onGet(/^\/api\/v1\/categories$/, () => json(CATEGORIES))
    this.onGet(/^\/api\/v1\/categories\/stats$/, () => json(CATEGORY_STATS))
    this.onGet(/^\/api\/v1\/articles$/, (call) => {
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      return json(articleItems(0), {
        total: 0,
        limit,
        offset,
        sort: call.query.get('sort') ?? 'published_desc',
        undated_excluded: 0,
      })
    })
    this.onGet(/^\/api\/v1\/articles\/[^/]+\/checklist$/, () =>
      contractError('error-404-checklist'),
    )
    this.onPost(/^\/api\/v1\/articles\/[^/]+\/checklist$/, () =>
      errorResponse(409, '清单正在生成，请稍后重试', { code: 40901 }),
    )
    this.onGet(/^\/api\/v1\/search$/, () => json(searchPayload()))
    this.onGet(/^\/api\/v1\/recommendations$/, (call) =>
      json([], { total: 0, limit: Number(call.query.get('limit') ?? 10), personalized: false }),
    )
    this.onGet(/^\/api\/v1\/todos$/, () => json([], { total: 0 }))
    this.onGet(/^\/api\/v1\/me\/favorites$/, () => json([], { total: 0, limit: 20, offset: 0 }))
    this.onGet(/^\/api\/v1\/me\/history$/, () => json([], { total: 0, limit: 20, offset: 0 }))
    this.onPost(/^\/api\/v1\/me\/history$/, () => ({ status: 204, body: undefined }))
    this.onPost(/^\/api\/v1\/me\/favorites$/, () => ({ status: 204, body: undefined }))
    this.onPost(/^\/api\/v1\/me\/favorites\/batch-delete$/, (call) => {
      const body = (call.body ?? {}) as { article_ids?: unknown }
      const ids = Array.isArray(body.article_ids)
        ? body.article_ids.filter((id): id is string => typeof id === 'string')
        : []
      const results = ids.map((id) => ({
        article_id: id,
        status: 'already_absent',
        removed: false,
        removed_count: 0,
        code: 'not_favorited',
        retryable: false,
      }))
      return json(
        {
          requested_count: ids.length,
          unique_count: results.length,
          removed_count: 0,
          not_removed_count: results.length,
          failed_count: 0,
          favorite_total: 0,
          idempotent_replay: false,
          results,
        },
        { favorite_total: 0, count: results.length },
      )
    })
    this.on('DELETE', /^\/api\/v1\/me\/favorites\/[^/]+$/, () => ({ status: 204, body: undefined }))
    this.on('DELETE', /^\/api\/v1\/me\/history$/, () => ({ status: 204, body: undefined }))
    this.onGet(/^\/api\/v1\/me\/preferences$/, () =>
      json({ industries: [], push_enabled: true, digest_time: '09:00' }),
    )
    this.on('PUT', /^\/api\/v1\/me\/preferences$/, (call) => json(call.body ?? {}))
    this.onGet(/^\/api\/v1\/admin\/stats$/, () =>
      json({
        totals: { articles: 10, sources: 2, users: 3, active_users: 1 },
        daily: [],
        categories: [],
        jobs: { succeeded: 1, failed: 0, success_rate: 1 },
      }),
    )
    this.onGet(/^\/api\/v1\/admin\/sites$/, () => json([]))
    this.onGet(/^\/api\/v1\/admin\/users$/, () => json([], { total: 0, limit: 20, offset: 0 }))
    this.onGet(/^\/api\/v1\/admin\/operation-logs$/, () =>
      json([], { total: 0, limit: 20, offset: 0 }),
    )
    this.onGet(/^\/api\/v1\/jobs\/[^/]+$/, () =>
      errorResponse(404, '作业不存在', { code: 40403, error: { code: 'job_not_found' } }),
    )
  }
}

const apiByPage = new WeakMap<Page, MockApi>()

export function getMockApi(page: Page): MockApi | undefined {
  return apiByPage.get(page)
}

export async function mockApi(page: Page): Promise<MockApi> {
  const api = new MockApi(page)
  apiByPage.set(page, api)
  await api.install()
  return api
}

export const KNOWN_USERS = { USER_A, USER_B, USER_TEMP, ADMIN }
