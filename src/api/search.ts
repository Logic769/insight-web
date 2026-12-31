import { http } from './http'
import type { ScoreVersion, ValueBand } from '../utils/relevance'

/** 单条检索结果的相关度明细（后端算好，前端只展示） */
export interface SearchRelevance {
  score: number
  tag_confidence: number
  title_hits: number
  body_hits: number
  matched_tags: string[]
  matched_terms: string[]
  /** 纯语义/混合检索的文章级语义相似度；关键词/补集项为 null */
  semantic_score?: number | null
}

/** 一条命中的标签（/v1/search 的形状：一定带 evidence 与 engine） */
export interface SearchTag {
  tag: string
  confidence: number
  /** 命中依据：原文片段；后端允许为 null */
  evidence: string | null
  engine: string
}

/**
 * /v1/articles 列表里的标签：字段比 /v1/search 少一个 evidence
 * （列表不返回原文依据，省带宽）。两个端点的形状不同，不能共用一个类型。
 */
export interface ListTag {
  tag: string
  confidence: number
  engine: string
}

export interface SearchItem {
  article_id: string
  /** 来源标识，如 most_kjjh / shpolicy_ssme */
  source: string
  /** 原文链接 */
  url: string
  title: string
  published_at: string | null
  published_at_utc: string | null
  content_length: number
  category: string | null
  category_confidence: number | null
  /** 受控行业 id（app/vocab/industries.json） */
  industry: string | null
  industry_confidence: number | null
  /** 后端返回的是对象数组，不是字符串数组（要标签名用 tags.map((t) => t.tag)） */
  tags: SearchTag[]
  /** 查询相关度明细（关键词命中打分），用于排序与命中提示 */
  relevance: SearchRelevance
  /** 文章级语义相关度（0-1）；legacy 回退字段，优先使用 value_score/value_band */
  relevance_score?: number | null
  /** 价值/语义打分引擎 */
  relevance_engine?: string | null
  /** 价值理由/AI 摘要 */
  relevance_reason?: string | null
  /** 文章价值分（0-1，value-v2）；legacy 模式为 null，需回退 relevance_score */
  value_score?: number | null
  /** 服务端计算的价值档位；缺失时前端按显示分回退分档 */
  value_band?: ValueBand | null
  /** 分类贴合度（0-1，默认不向用户展示） */
  category_fit?: number | null
  /** 打分版本：value-v2 / legacy-v1 */
  score_version?: ScoreVersion | null
  /** include_body=true 时才有 */
  body?: string
  /** WP9 v2 结果来源：semantic / keyword / keyword_complement（旧服务缺失） */
  retrieval?: 'semantic' | 'keyword' | 'keyword_complement' | string
}

export interface SearchGroup {
  category: string
  /** 该大类在候选库里的命中总数，不是 items 的长度（items 被 per_category 截断） */
  count: number
  items: SearchItem[]
}

/** 类内排序键；后端只接受这三个值，前端不要自己再排序 */
export type SearchSort = 'relevance' | 'published_desc' | 'published_asc'

export interface SearchPayload {
  query: string
  matched_tags: string[]
  terms: string[]
  total: number
  groups: SearchGroup[]
  /** 每类封顶后实际返回的条目总数，与 total 不同 */
  returned?: number
  /**
   * 候选集是否被打满（后端最多取 2000 行候选）。
   *
   * 为 true 时 total 只是下界，界面要说明「结果可能不完整」。生产库只有几百篇时
   * 恒为 false，但它不是死字段：泛词（如「项目」）在大库上会真的触发。
   */
  truncated?: boolean
  sort?: SearchSort
  /** 每类封顶后实际返回的条目总数（后端字段 count，与 total 不同） */
  count?: number
  /** 实际检索模式：keyword（含语义不可用回退）/ semantic / hybrid */
  mode?: 'keyword' | 'semantic' | 'hybrid' | string
  /** WP9 v2：语义状态 ok / fallback / not_requested；旧服务缺失 */
  semantic_status?: 'ok' | 'fallback' | 'not_requested' | string
  /** WP9 v2：回退原因安全枚举（不展示给用户，仅做映射/埋点） */
  fallback_reason?: string
  /** WP9 v2：回退的用户安全提示文案 */
  fallback_message?: string
  /** WP9 v2：仅表示语义候选 top-K 截断，与旧 truncated 区分 */
  semantic_candidates_truncated?: boolean
  /** WP9 v2：语义索引覆盖情况 */
  embedding_coverage?: {
    model?: string
    total?: number
    covered?: number
    missing?: number
    coverage?: number
    retryable?: number
    index_state?: 'ready' | 'updating' | 'empty' | string
    runtime_available?: boolean
  } | null
  /** 语义/混合检索附加信息；keyword 回退时可能带 fallback_reason */
  semantic?: {
    fallback_reason?: string
    fallback_code?: string
    fallback_message?: string
    reranked?: boolean
    candidates_truncated?: boolean
    keyword_truncated?: boolean
    keyword_complement_candidates?: number
    keyword_complement_truncated?: boolean
    [key: string]: unknown
  } | null
  /** total 的统计口径：exact / lower_bound；旧值 candidate 作为 lower_bound 兼容别名 */
  total_scope?: string
  /** 是否还有未返回的命中（旧字段兼容） */
  has_more?: boolean
  /**
   * 带日期过滤时被排除的「两个时间列都判不出日期」的条数（不带过滤时恒为 0）。
   *
   * total 只数筛完剩下的，用户看到「共 20 条」而库里其实还有命中但没有日期的条目时
   * 会以为丢了数据，所以要单独把这类条数说出来。
   */
  undated_excluded?: number
}

interface ApiEnvelope<T> {
  data: T
}

export interface SearchOptions {
  /** 只在这些大类里检索 */
  categories?: string[]
  /** 只在这些来源（站点）里检索 */
  sources?: string[]
  /** 只在这些受控行业里检索（空数组 = 不筛） */
  industries?: string[]
  /** 发布日期下限 YYYY-MM-DD（含当天） */
  publishedFrom?: string
  /** 发布日期上限 YYYY-MM-DD（含当天） */
  publishedTo?: string
  /** 类内排序，默认 relevance（后端按 0.7 标签 + 0.2 标题 + 0.1 正文算） */
  sort?: SearchSort
  /** 服务端价值档位过滤；「仅看高价值」传 high */
  valueBand?: ValueBand
  /** @deprecated 旧版 min_relevance 阈值（0-1）；新筛选请使用 valueBand */
  minRelevance?: number
  /** 每个大类返回多少条（后端上限 100） */
  perCategory?: number
  /** 是否返回正文（默认 false，省带宽） */
  includeBody?: boolean
  /** 页面卸载或切换关键词时中止在途请求 */
  signal?: AbortSignal
}

/**
 * GET /v1/search
 *
 * 注意：后端排序已经是最终顺序，前端**不要再排序**，直接按 groups[].items[] 顺序渲染。
 *
 * 时间与来源过滤同样在后端做，前端只传参数。两处口径必须记住，否则界面会看起来
 * 「筛错了」：
 * - **日期过滤按卡片上显示的那一天**（站点墙钟 published_at 的日期），与 published_at
 *   展示的日期严格一致。后端不是按 UTC 真实时刻筛的：生产库 29% 的条目两者不同日，
 *   筛 11-01 却返回卡片写着 11-03 的条目，用户会以为筛错了。
 * - 排序按真实时刻 published_at_utc（混时区站点才不会被墙钟排错）。
 */
export async function searchArticles(
  q: string,
  options: SearchOptions = {},
): Promise<SearchPayload> {
  const qs = new URLSearchParams()
  qs.set('q', q)
  qs.set('per_category', String(options.perCategory ?? 100))
  qs.set('include_body', String(options.includeBody ?? false))
  if (options.sort) qs.set('sort', options.sort)
  if (options.valueBand) qs.set('value_band', options.valueBand)
  if (options.minRelevance !== undefined) {
    qs.set('min_relevance', String(options.minRelevance))
  }
  if (options.publishedFrom) qs.set('published_from', options.publishedFrom)
  if (options.publishedTo) qs.set('published_to', options.publishedTo)
  for (const category of options.categories ?? []) {
    qs.append('category', category)
  }
  for (const source of options.sources ?? []) {
    qs.append('source', source)
  }
  for (const industry of options.industries ?? []) {
    qs.append('industry', industry)
  }

  const path = `/v1/search?${qs.toString()}`
  const res = options.signal
    ? await http.get<ApiEnvelope<SearchPayload>>(path, { signal: options.signal })
    : await http.get<ApiEnvelope<SearchPayload>>(path)
  return res.data
}
