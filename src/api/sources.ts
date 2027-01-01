import { currentAuthToken, http } from './http'
import { createSharedRequest } from './sharedRequest'

/**
 * 新闻来源（站点）统计。
 * 后端 GET /v1/sources 直接给「已分析文章里出现过的 source 及其统计」，
 * 不再维护一份前端静态站点清单——站点是爬虫配置出来的，前端写死必然漂移。
 */
export interface SourceStat {
  source: string
  /**
   * 传给 /v1/search、/v1/articles 的 source 筛选值。
   * 未标注来源（source 为空串）的条目由后端给出显式 token（__unlabeled__），
   * 因为空串在 HTTP 层表示「清空多选」会被丢弃，不能拿 source 字段直接当筛选值。
   */
  source_filter?: string
  count: number
  /** 该来源下已分析文章的平均分类置信度（0-1），没有数据时为 null */
  avg_confidence: number | null
  /** 该来源最新一篇的真实发布时间（UTC ISO8601），没有数据时为 null */
  latest_published_at: string | null
}

/** 来源条目的筛选值：优先用后端给的 source_filter，旧后端没有该字段时退回 source */
export function sourceFilterOf(item: Pick<SourceStat, 'source' | 'source_filter'>): string {
  return item.source_filter || item.source
}

interface SourcesResponse {
  data: SourceStat[]
}

let cache: SourceStat[] | null = null
/** 缓存所属登录态（token）：登出/切换用户后旧缓存立即失效，不跨账号复用 */
let cacheToken: string | null = null
/** 请求代次：force=true 发起的新请求推进代次，旧响应不能覆盖新缓存 */
let generation = 0
/**
 * 共享在飞请求：底层 fetch 不绑定任何单一调用者的 signal（M-1 修复）。
 * 每个调用者的 signal 只作用于自己的等待；只有全部调用者都取消时才中止底层请求。
 */
const shared = createSharedRequest<SourceStat[]>((signal) =>
  http.get<SourcesResponse>('/v1/sources', { signal }).then((res) => res.data ?? []),
)

/**
 * 来源列表。
 *
 * 缓存策略与 tags 不同：点了「刷新数据」必须能拿到新来源，所以对外暴露
 * `force` 而不是永不失效的模块级缓存；并发的多个调用共用同一个在飞请求，
 * 避免同一屏里发两次。
 */
export async function listSources(
  force = false,
  options: { signal?: AbortSignal } = {},
): Promise<SourceStat[]> {
  syncAuthScope()
  if (!force && cache) return cache
  if (force) {
    cache = null
    generation += 1
  }
  const current = generation
  const list = await shared.run({ signal: options.signal, fresh: force })
  // 只有最新一代请求能写缓存：旧请求迟到时不能覆盖新数据
  if (current === generation) cache = list
  return list
}

/** 供测试与「刷新数据」使用：清掉模块级缓存 */
export function resetSourceCache(): void {
  generation += 1
  cache = null
  cacheToken = currentAuthToken()
  shared.detach()
}

function syncAuthScope(): void {
  const token = currentAuthToken()
  if (token === cacheToken) return
  cacheToken = token
  cache = null
  generation += 1
  shared.detach()
}
