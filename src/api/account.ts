import { http, HttpError, classifyRecovery } from './http'
import { normalizeTotalScope, type TotalScope } from '../utils/pagination'

export interface FavoriteItem {
  article_id: string
  favorited_at: string
  title: string
  source: string
  url: string
  published_at: string | null
  published_at_utc: string | null
  category: string | null
  category_confidence: number | null
  content_length: number | null
}

export interface HistoryItem {
  article_id: string
  viewed_at: string
  title: string
  source: string
  url: string
  published_at: string | null
  published_at_utc: string | null
  category: string | null
  category_confidence: number | null
  content_length: number | null
}

export interface PageMeta {
  total: number
  count?: number
  limit?: number
  offset?: number
  has_more?: boolean
  total_scope?: string
  as_of?: string
}

export interface ListResult<T> {
  items: T[]
  total: number
  /** WP9 v2：缺失时兼容旧服务，按旧逻辑展示 */
  totalScope?: TotalScope
  count?: number
  hasMore?: boolean
}

export interface AccountListOptions {
  /** 页面卸载 / 切页 / 连续筛选时中止在途请求 */
  signal?: AbortSignal
}

export interface RemoveFavoriteResult {
  article_id?: string
  favorite?: boolean
  /** 服务端真实是否删除了一条收藏；false 表示未发生变更，客户端不得扣减总数 */
  removed?: boolean
}

export type BatchDeleteItemStatus = 'removed' | 'already_absent' | 'invalid' | 'failed' | string

export interface BatchDeleteResultItem {
  article_id: string
  status: BatchDeleteItemStatus
  /** 只有严格为 true 才代表本次实际删除，可移除本地列表 / 计入变更 */
  removed: boolean
  removed_count: number
  code: string | null
  retryable: boolean
}

export interface BatchDeleteResponse {
  requested_count: number
  unique_count: number
  removed_count: number
  not_removed_count: number
  failed_count: number
  /** 事务提交后服务端剩余收藏总数；灰度回退逐条 DELETE 时可能缺失 */
  favorite_total?: number
  idempotent_replay: boolean
  results: BatchDeleteResultItem[]
  /** 仅在客户端 >100 分块且后续块失败时出现：保留前面已成功块结果与失败块上下文 */
  chunk_failures?: BatchChunkFailure[]
}

export interface BatchChunkFailure {
  article_ids: string[]
  idempotency_key: string
  code: string
  message: string
  retryable: boolean
  retry_after_seconds?: number
}

export interface BatchRemoveOptions {
  /** 同一用户操作超时重试必须复用同一个 key；新操作生成新 key */
  idempotencyKey?: string
  signal?: AbortSignal
}

export interface Preferences {
  industries: string[]
  push_enabled: boolean
  digest_time: string
  updated_at?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizeList<T>(payload: { data?: T[]; meta?: PageMeta }): ListResult<T> {
  const items = Array.isArray(payload.data) ? payload.data : []
  const meta = (isRecord(payload.meta) ? payload.meta : {}) as PageMeta
  const total =
    typeof meta.total === 'number' && Number.isFinite(meta.total) ? meta.total : items.length
  const result: ListResult<T> = { items, total }
  // 只在服务端给出 v2 分页字段时附加，保持旧服务/旧测试的 {items,total} 形状
  if (meta.total_scope !== undefined || meta.has_more !== undefined) {
    result.totalScope = normalizeTotalScope(meta.total_scope)
    result.count = typeof meta.count === 'number' ? meta.count : items.length
    result.hasMore = typeof meta.has_more === 'boolean' ? meta.has_more : undefined
  }
  return result
}

export function createIdempotencyKey(prefix = 'fav'): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
  } catch {
    // ignore
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

/** 规范化批删响应：缺字段不崩、不猜测成功（removed 严格 === true），未知 status 原样保留。 */
export function normalizeBatchDeleteResponse(raw: unknown): BatchDeleteResponse {
  const obj = isRecord(raw) ? raw : {}
  const rawResults = Array.isArray(obj.results) ? obj.results : []
  const results: BatchDeleteResultItem[] = rawResults.map((entry) => {
    const item = isRecord(entry) ? entry : {}
    const status = typeof item.status === 'string' && item.status !== '' ? item.status : 'unknown'
    const removed = item.removed === true
    return {
      article_id: typeof item.article_id === 'string' ? item.article_id : '',
      status,
      removed,
      removed_count: finiteNumber(item.removed_count) ?? 0,
      code: typeof item.code === 'string' && item.code !== '' ? item.code : null,
      retryable: item.retryable === true,
    }
  })
  const removedCount = finiteNumber(obj.removed_count) ?? 0
  const uniqueCount = finiteNumber(obj.unique_count) ?? results.length
  const notRemovedCount =
    finiteNumber(obj.not_removed_count) ?? Math.max(0, uniqueCount - removedCount)
  const favoriteTotal = finiteNumber(obj.favorite_total)
  return {
    requested_count: finiteNumber(obj.requested_count) ?? results.length,
    unique_count: uniqueCount,
    removed_count: removedCount,
    not_removed_count: notRemovedCount,
    failed_count: finiteNumber(obj.failed_count) ?? 0,
    ...(favoriteTotal !== undefined ? { favorite_total: favoriteTotal } : {}),
    idempotent_replay: obj.idempotent_replay === true,
    results,
  }
}

export async function listFavorites(
  limit = 50,
  offset = 0,
  options: AccountListOptions = {},
): Promise<ListResult<FavoriteItem>> {
  const payload = await http.get<{ data: FavoriteItem[]; meta: PageMeta }>('/v1/me/favorites', {
    params: { limit, offset },
    ...(options.signal ? { signal: options.signal } : {}),
  })
  return normalizeList(payload)
}

export async function addFavorite(articleId: string): Promise<void> {
  await http.post<void>('/v1/me/favorites', { article_id: articleId }, { retries: 0 })
}

export async function removeFavorite(articleId: string): Promise<RemoveFavoriteResult> {
  const res = await http.delete<{ data?: RemoveFavoriteResult } | undefined>(
    `/v1/me/favorites/${encodeURIComponent(articleId)}`,
    { retries: 0 },
  )
  return res?.data ?? {}
}

async function fallbackRemoveIndividually(ids: string[]): Promise<BatchDeleteResponse> {
  const results: BatchDeleteResultItem[] = []
  for (const id of ids) {
    try {
      const result = await removeFavorite(id)
      if (result?.removed === true) {
        results.push({
          article_id: id,
          status: 'removed',
          removed: true,
          removed_count: 1,
          code: null,
          retryable: false,
        })
      } else if (typeof result?.removed === 'boolean') {
        results.push({
          article_id: id,
          status: 'already_absent',
          removed: false,
          removed_count: 0,
          code: 'not_favorited',
          retryable: false,
        })
      } else {
        // 空响应/缺 removed 字段：不擅自确认移除，保留并交刷新对账
        results.push({
          article_id: id,
          status: 'failed',
          removed: false,
          removed_count: 0,
          code: 'unconfirmed_remove',
          retryable: true,
        })
      }
    } catch (error) {
      const retryable =
        error instanceof HttpError
          ? error.retryable || classifyRecovery(error) === 'retry_later'
          : true
      results.push({
        article_id: id,
        status: 'failed',
        removed: false,
        removed_count: 0,
        code:
          error instanceof HttpError && error.machineCode ? error.machineCode : 'request_failed',
        retryable,
      })
    }
  }
  const removedCount = results.filter((item) => item.removed).length
  return {
    requested_count: ids.length,
    unique_count: results.length,
    removed_count: removedCount,
    not_removed_count: results.length - removedCount,
    failed_count: results.filter((item) => item.status === 'failed').length,
    idempotent_replay: false,
    results,
  }
}

const BATCH_DELETE_MAX = 100

function chunkFailureInfo(error: unknown): {
  code: string
  message: string
  retryable: boolean
  retry_after_seconds?: number
} {
  if (error instanceof HttpError) {
    const retryable =
      error.retryable ||
      error.recoveryClass === 'retry_later' ||
      error.recoveryClass === 'retry_wait'
    return {
      code: error.machineCode || 'request_failed',
      message: error.message || '请求失败',
      retryable,
      ...(error.retryAfterSeconds !== undefined
        ? { retry_after_seconds: error.retryAfterSeconds }
        : {}),
    }
  }
  return { code: 'request_failed', message: '请求失败', retryable: true }
}

/**
 * POST /v1/me/favorites/batch-delete（WP9 v2）。
 * - 按 <=100 分块，每块独立 Idempotency-Key；同一次重试由调用方复用 key。
 * - 单请求单事务：503/409 等错误直接抛出 HttpError，不返回部分 results。
 * - 端点未部署（404/405）时回退逐条 DELETE，仅 removed===true 才计为已删除。
 */
export async function batchRemoveFavorites(
  articleIds: string[],
  options: BatchRemoveOptions = {},
): Promise<BatchDeleteResponse> {
  const ids = Array.isArray(articleIds) ? articleIds.filter((id) => typeof id === 'string') : []
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += BATCH_DELETE_MAX) {
    chunks.push(ids.slice(index, index + BATCH_DELETE_MAX))
  }
  const responses: BatchDeleteResponse[] = []
  const chunkFailures: BatchChunkFailure[] = []
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index]!
    const key =
      options.idempotencyKey !== undefined
        ? chunks.length === 1
          ? options.idempotencyKey
          : `${options.idempotencyKey}-${index + 1}`
        : createIdempotencyKey('fav')
    try {
      const res = await http.post<{ data?: unknown; meta?: Record<string, unknown> }>(
        '/v1/me/favorites/batch-delete',
        { article_ids: chunk },
        {
          retries: 0,
          headers: { 'Idempotency-Key': key },
          ...(options.signal ? { signal: options.signal } : {}),
        },
      )
      const normalized = normalizeBatchDeleteResponse(res?.data)
      const metaTotal = res?.meta ? finiteNumber(res.meta.favorite_total) : undefined
      if (normalized.favorite_total === undefined && metaTotal !== undefined) {
        normalized.favorite_total = metaTotal
      }
      responses.push(normalized)
    } catch (error) {
      if (error instanceof HttpError && (error.status === 404 || error.status === 405)) {
        responses.push(await fallbackRemoveIndividually(chunk))
        continue
      }
      // 首块失败（含单请求批删）直接抛出原错误；已有成功块时保留其业务结果并标记失败块
      if (responses.length === 0) throw error
      const info = chunkFailureInfo(error)
      chunkFailures.push({
        article_ids: [...chunk],
        idempotency_key: key,
        ...info,
      })
      responses.push({
        requested_count: chunk.length,
        unique_count: chunk.length,
        removed_count: 0,
        not_removed_count: chunk.length,
        failed_count: chunk.length,
        idempotent_replay: false,
        results: chunk.map((id) => ({
          article_id: id,
          status: 'failed',
          removed: false,
          removed_count: 0,
          code: info.code,
          retryable: info.retryable,
        })),
      })
      break
    }
  }
  if (responses.length === 0) {
    return {
      requested_count: 0,
      unique_count: 0,
      removed_count: 0,
      not_removed_count: 0,
      failed_count: 0,
      idempotent_replay: false,
      results: [],
    }
  }
  if (responses.length === 1 && chunkFailures.length === 0) return responses[0]!
  const results = responses.flatMap((item) => item.results)
  const removedCount = responses.reduce((sum, item) => sum + item.removed_count, 0)
  const uniqueCount = responses.reduce((sum, item) => sum + item.unique_count, 0)
  const lastTotal = [...responses].reverse().find((item) => item.favorite_total !== undefined)
  return {
    requested_count: responses.reduce((sum, item) => sum + item.requested_count, 0),
    unique_count: uniqueCount,
    removed_count: removedCount,
    not_removed_count: Math.max(0, uniqueCount - removedCount),
    failed_count: responses.reduce((sum, item) => sum + item.failed_count, 0),
    ...(lastTotal?.favorite_total !== undefined
      ? { favorite_total: lastTotal.favorite_total }
      : {}),
    idempotent_replay: responses.every((item) => item.idempotent_replay),
    results,
    ...(chunkFailures.length ? { chunk_failures: chunkFailures } : {}),
  }
}

export async function listHistory(
  limit = 50,
  offset = 0,
  options: AccountListOptions = {},
): Promise<ListResult<HistoryItem>> {
  const payload = await http.get<{ data: HistoryItem[]; meta: PageMeta }>('/v1/me/history', {
    params: { limit, offset },
    ...(options.signal ? { signal: options.signal } : {}),
  })
  return normalizeList(payload)
}

/** 兼容/显式回补入口：正常详情流程由后端 GET 自动记录历史（WP9 单一 owner），不要额外调用。 */
export async function recordHistory(articleId: string): Promise<void> {
  await http.post<void>(
    '/v1/me/history',
    { article_id: articleId },
    { retries: 0, trackLoading: false },
  )
}

export async function clearHistory(): Promise<void> {
  await http.delete<void>('/v1/me/history', { retries: 0 })
}

export async function getPreferences(): Promise<Preferences> {
  return http.get<{ data: Preferences }>('/v1/me/preferences').then((payload) => payload.data)
}

export async function savePreferences(input: Preferences): Promise<Preferences> {
  const body = {
    industries: input.industries,
    push_enabled: input.push_enabled,
    digest_time: input.digest_time,
  }
  return http.put<{ data: Preferences }>('/v1/me/preferences', body).then((payload) => payload.data)
}
