import { currentAuthToken, http } from './http'
import { createSharedRequest } from './sharedRequest'

/**
 * 标签词表（闭集）。
 * 后端只在文章上返回标签 id（如 policy_release），中文名要查词表；
 * 详情页、检索页都用它把 id 渲染成可读名称。
 */
export interface TagDef {
  id: string
  name: string
  group: string
  keywords: string[]
  article_count: number
}

interface TagsResponse {
  data: TagDef[]
  meta?: { total?: number; vocab_version?: number }
}

let cache: TagDef[] | null = null
/** 缓存所属登录态（token）：登出/切换用户后旧缓存立即失效，不跨账号复用 */
let cacheToken: string | null = null
/** 请求代次：force=true 或切登录态时推进，旧响应不能覆盖新缓存 */
let generation = 0
const shared = createSharedRequest<TagDef[]>((signal) =>
  http.get<TagsResponse>('/v1/tags', { signal }).then((res) => res.data ?? []),
)

/** 清空词表缓存。 */
export function resetTagCache(): void {
  generation += 1
  cache = null
  cacheToken = currentAuthToken()
  shared.detach()
}

export async function listTags(
  options: { signal?: AbortSignal; force?: boolean } = {},
): Promise<TagDef[]> {
  syncAuthScope()
  const force = options.force === true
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

function syncAuthScope(): void {
  const token = currentAuthToken()
  if (token === cacheToken) return
  cacheToken = token
  cache = null
  generation += 1
  shared.detach()
}

/** 词表里查不到时退回 id 本身，不要让界面出现空白标签 */
export function tagName(tags: TagDef[], id: string): string {
  return tags.find((item) => item.id === id)?.name ?? id
}
