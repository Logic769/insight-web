import { http, HttpError } from './http'
import type { ScoreVersion, ValueBand } from '../utils/relevance'

export interface ArticleTag {
  tag: string
  confidence: number
  evidence: string | null
  engine: string
}

export interface ExtractionField {
  value: unknown
  raw_text: string | null
  confidence: number
  verified: boolean
}

export interface ArticleDetail {
  article_id: string
  source: string
  url: string
  title: string
  published_at: string | null
  published_at_utc: string | null
  content_length: number
  body: string | null
  /** 清洗后的正文 HTML（后端白名单过滤），缺失时前端用 MarkdownIt 渲染纯文本回退 */
  body_html?: string | null
  /** 当前登录用户是否已收藏；未登录时为 false */
  is_favorite?: boolean
  category: string | null
  category_confidence: number | null
  category_engine: string | null
  tag_engine: string | null
  extract_engine: string | null
  /** 文章级语义相关度（0-1）；legacy 回退字段，优先使用 value_score/value_band */
  relevance_score?: number | null
  relevance_engine?: string | null
  relevance_reason?: string | null
  /** 文章价值分（0-1，value-v2）；legacy 模式为 null，需回退 relevance_score */
  value_score?: number | null
  /** 服务端计算的价值档位；缺失时前端按显示分回退分档 */
  value_band?: ValueBand | null
  /** 分类贴合度（0-1，默认不向用户展示） */
  category_fit?: number | null
  /** 打分版本：value-v2 / legacy-v1 */
  score_version?: ScoreVersion | null
  /** 价值分维度明细（对象或 null，本期 UI 不展示） */
  value_dimensions?: Record<string, unknown> | null
  /** 价值分证据（对象或 null，本期 UI 不展示） */
  value_evidence?: Record<string, unknown> | null
  analyzed_at: string
  tags: ArticleTag[]
  extractions: Record<string, Record<string, ExtractionField>>
}

export interface ChecklistItem {
  text: string
  basis: 'excerpt' | 'suggested'
  source_text?: string
  verified: boolean
}

export interface ArticleChecklist {
  article_id: string
  title: string
  url: string
  engine: string
  generated_at: string
  items: ChecklistItem[]
}

interface ApiEnvelope<T> {
  data: T
}

export interface ApiRequestOptions {
  signal?: AbortSignal
}

/** GET /v1/articles/{article_id} —— 单篇详情：标签 + 抽取结果 */
export async function getArticle(
  articleId: string,
  options: ApiRequestOptions = {},
): Promise<ArticleDetail> {
  const path = `/v1/articles/${encodeURIComponent(articleId)}`
  const res = options.signal
    ? await http.get<ApiEnvelope<ArticleDetail>>(path, { signal: options.signal })
    : await http.get<ApiEnvelope<ArticleDetail>>(path)
  return res.data
}

/**
 * GET /v1/articles/{article_id}/checklist —— 申报准备清单
 * 没有清单时后端返回 404（错误码 checklist_not_found），这里转成 null，不当作错误。
 */
export async function getChecklist(
  articleId: string,
  options: ApiRequestOptions = {},
): Promise<ArticleChecklist | null> {
  try {
    const path = `/v1/articles/${encodeURIComponent(articleId)}/checklist`
    const res = options.signal
      ? await http.get<ApiEnvelope<ArticleChecklist>>(path, { signal: options.signal })
      : await http.get<ApiEnvelope<ArticleChecklist>>(path)
    return res.data
  } catch (error) {
    // 只有明确的「清单不存在」（40402 / checklist_not_found）才当成没有清单；
    // 40401 文章不存在、路由 404 等其它 404 必须继续抛错，不能被吞成空清单。
    if (
      error instanceof HttpError &&
      error.status === 404 &&
      (error.code === 40402 || error.machineCode === 'checklist_not_found')
    ) {
      return null
    }
    throw error
  }
}

/**
 * POST /v1/articles/{article_id}/checklist —— 按需生成申报准备清单
 * force=false 时后端复用已有清单（幂等）；force=true 才重新生成。
 * 生成要调用 LLM（后端默认超时 60 秒），不能用默认的 10 秒请求超时，否则前端先中断。
 */
export async function generateChecklist(
  articleId: string,
  force = false,
  options: ApiRequestOptions = {},
): Promise<ArticleChecklist> {
  const requestOptions = {
    timeout: 90_000,
    ...(options.signal ? { signal: options.signal } : {}),
  }
  const res = await http.post<ApiEnvelope<ArticleChecklist>>(
    `/v1/articles/${encodeURIComponent(articleId)}/checklist`,
    { force },
    requestOptions,
  )
  return res.data
}
