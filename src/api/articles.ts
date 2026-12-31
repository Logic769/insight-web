import { http } from './http'
import type { ListTag } from './search'
import type { ScoreVersion, ValueBand } from '../utils/relevance'
import { normalizeTotalScope, type TotalScope } from '../utils/pagination'

/** 列表里的一篇文章（GET /v1/articles 的 data 项） */
export interface ArticleListItem {
  article_id: string
  source: string
  url: string
  title: string
  published_at: string | null
  published_at_utc: string | null
  content_length: number
  category: string | null
  category_confidence: number | null
  category_engine: string | null
  /** 受控行业 id（app/vocab/industries.json），历史未分类行为空串 */
  industry: string | null
  industry_confidence: number | null
  industry_engine: string | null
  tag_engine: string | null
  extract_engine: string | null
  analyzed_at: string
  body: string | null
  /** 列表的标签没有 evidence 字段，与 /v1/search 的 SearchTag 不是同一个形状 */
  tags: ListTag[]
  /** 个性化推荐综合分（0-1，画像/内容质量混合）；文章价值分见 value_score */
  relevance?: number | null
  /** 文章级语义相关度（0-1）；legacy 兼容字段，新字段缺失时才回退使用 */
  relevance_score?: number | null
  /** 价值/语义打分引擎 */
  relevance_engine?: string | null
  /** 价值理由/AI 摘要，高价值时可用作卡片关键要素摘要 */
  relevance_reason?: string | null
  /** 文章价值分（0-1，value-v2）；legacy 模式为 null，需回退 relevance_score */
  value_score?: number | null
  /** 服务端计算的价值档位；缺失时前端按显示分回退分档 */
  value_band?: ValueBand | null
  /** 分类贴合度（0-1，默认不向用户展示） */
  category_fit?: number | null
  /** 打分版本：value-v2 / legacy-v1 */
  score_version?: ScoreVersion | null
}

/**
 * 列表排序键。
 * value_score_* 按服务端价值分排；relevance_score_* 保留兼容，relevance_* 是旧画像综合分。
 */
export type ArticleSort =
  | 'published_desc'
  | 'published_asc'
  | 'confidence_desc'
  | 'confidence_asc'
  | 'relevance_desc'
  | 'relevance_asc'
  | 'relevance_score_desc'
  | 'relevance_score_asc'
  | 'value_score_desc'
  | 'value_score_asc'

export interface ArticleListPage {
  items: ArticleListItem[]
  total: number
  limit: number
  offset: number
  sort: ArticleSort
  /** 两个时间列都为空、无法判断是否落在时间区间内的行数（被排除） */
  undatedExcluded: number
  /** WP9 v2 分页口径（旧服务缺失时保持 undefined，由页面保守展示） */
  totalScope?: TotalScope
  count?: number
  hasMore?: boolean
}

/** 后端这个端点的 meta 恒存在（app/main.py 显式返回），不做可选兜底以免掩盖契约漂移 */
interface ArticleListEnvelope {
  data: ArticleListItem[]
  meta: {
    total: number
    limit: number
    offset: number
    sort: ArticleSort
    undated_excluded: number
    count?: number
    has_more?: boolean
    total_scope?: string
  }
}

export interface ArticleListOptions {
  /** 大类 id，后端不接受未知值（返回空集） */
  category?: string
  /** 二级标签 id */
  tag?: string
  /** 只在这些来源（站点）里筛选 */
  sources?: string[]
  /** 只在这个受控行业里筛选（后端 /v1/articles 为单值参数） */
  industry?: string
  /** 发布日期下限 YYYY-MM-DD（含当天） */
  publishedFrom?: string
  /** 发布日期上限 YYYY-MM-DD（含当天） */
  publishedTo?: string
  /** 排序键，默认 published_desc */
  sort?: ArticleSort
  /** 服务端价值档位过滤；「仅高价值」传 high */
  valueBand?: ValueBand
  /** @deprecated 旧版 min_relevance 阈值（0-1）；新筛选请使用 valueBand */
  minRelevance?: number
  limit?: number
  offset?: number
  /** 页面卸载或切换筛选时中止在途请求 */
  signal?: AbortSignal
}

/** GET /v1/articles —— 分页列出已分析文章，可按大类 / 标签 / 来源 / 时间过滤并排序 */
export async function listArticles(options: ArticleListOptions = {}): Promise<ArticleListPage> {
  const params = new URLSearchParams()
  if (options.category) params.set('category', options.category)
  if (options.tag) params.set('tag', options.tag)
  if (options.sort) params.set('sort', options.sort)
  if (options.publishedFrom) params.set('published_from', options.publishedFrom)
  if (options.publishedTo) params.set('published_to', options.publishedTo)
  for (const source of options.sources ?? []) params.append('source', source)
  if (options.industry) params.set('industry', options.industry)
  if (options.valueBand) params.set('value_band', options.valueBand)
  if (options.minRelevance !== undefined) {
    params.set('min_relevance', String(options.minRelevance))
  }
  params.set('limit', String(options.limit ?? 20))
  params.set('offset', String(options.offset ?? 0))

  const path = `/v1/articles?${params.toString()}`
  const res = options.signal
    ? await http.get<ArticleListEnvelope>(path, { signal: options.signal })
    : await http.get<ArticleListEnvelope>(path)
  const result: ArticleListPage = {
    items: res.data,
    total: res.meta.total,
    limit: res.meta.limit,
    offset: res.meta.offset,
    sort: res.meta.sort,
    undatedExcluded: res.meta.undated_excluded,
  }
  if (res.meta.total_scope !== undefined || res.meta.has_more !== undefined) {
    result.totalScope = normalizeTotalScope(res.meta.total_scope)
    result.count = typeof res.meta.count === 'number' ? res.meta.count : res.data.length
    result.hasMore = typeof res.meta.has_more === 'boolean' ? res.meta.has_more : undefined
  }
  return result
}
