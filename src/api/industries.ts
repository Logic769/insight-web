import { currentAuthToken, http } from './http'
import { createSharedRequest } from './sharedRequest'

/**
 * 受控行业词表与各行业文章计数。
 * 后端 GET /v1/industries 的定义来自 app/vocab/industries.json（10 个行业，含 other 兜底），
 * 前端不写死行业清单——词表调整后界面自动跟上。
 */
export interface IndustryStat {
  id: string
  name: string
  description: string
  keywords: string[]
  article_count: number
}

interface IndustriesResponse {
  data: IndustryStat[]
  meta?: { total?: number; vocab_version?: number }
}

let cache: IndustryStat[] | null = null
/** 缓存所属登录态（token）：登出/切换用户后旧缓存立即失效，不跨账号复用 */
let cacheToken: string | null = null
/** 请求代次：force=true 发起的新请求推进代次，旧响应不能覆盖新缓存 */
let generation = 0
/**
 * 共享在飞请求：底层 fetch 不绑定任何单一调用者的 signal（M-1 修复）。
 * 每个调用者的 signal 只作用于自己的等待；只有全部调用者都取消时才中止底层请求。
 */
const shared = createSharedRequest<IndustryStat[]>((signal) =>
  http.get<IndustriesResponse>('/v1/industries', { signal }).then((res) => res.data ?? []),
)

/** 行业列表；并发调用共用同一个在飞请求，force 用于刷新计数 */
export async function listIndustries(
  force = false,
  options: { signal?: AbortSignal } = {},
): Promise<IndustryStat[]> {
  syncAuthScope()
  if (!force && cache) return cache
  if (force) {
    cache = null
    generation += 1
  }
  const current = generation
  const list = await shared.run({ signal: options.signal, fresh: force })
  if (current === generation) cache = list
  return list
}

/** 供测试与「刷新数据」使用：清掉模块级缓存 */
export function resetIndustryCache(): void {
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
