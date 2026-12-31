/**
 * 文章价值分的展示规则（value-v2 契约）。
 *
 * 客户端取分规则：
 * 1. 优先 value_score；缺失回退旧字段 relevance_score。
 * 2. 档位优先服务端 value_band；缺失时按显示分（四舍五入）≥80 高 / ≥60 中 / 其余低。
 * 3. 高价值标识（AI 要素摘要等）优先 value_band === high；缺失时回退显示分 ≥80。
 * 用户可见徽标统一显示「价值 N」，由 utils/format.ts 的 scoreToPercent 统一换算。
 */
import { scoreLevel, scoreToPercent, type ScoreLevel } from './format'

/** 服务端价值档位 */
export type ValueBand = 'high' | 'medium' | 'low'

/** 打分版本：value-v2 为价值分；legacy-v1 仅返回旧 relevance_score */
export type ScoreVersion = 'value-v2' | 'legacy-v1'

/** 列表 / 搜索 / 详情 / 推荐条目共有的价值分字段 */
export interface ValueScoreFields {
  value_score?: number | null
  value_band?: ValueBand | null
  relevance_score?: number | null
}

function validNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && !Number.isNaN(value)
}

export function isValueBand(value: unknown): value is ValueBand {
  return value === 'high' || value === 'medium' || value === 'low'
}

/** 价值分来源：value_score 优先，缺失或非法时回退 relevance_score */
export function resolveValueScore(fields: ValueScoreFields): number | null {
  if (validNumber(fields.value_score)) return fields.value_score
  if (validNumber(fields.relevance_score)) return fields.relevance_score
  return null
}

/** 0-100 整数价值分（四舍五入并夹在 0-100） */
export function valuePercent(fields: ValueScoreFields): number | null {
  return scoreToPercent(resolveValueScore(fields))
}

/** 档位：优先服务端 value_band，缺失时按显示分 ≥80/≥60 分档 */
export function valueLevel(fields: ValueScoreFields): ScoreLevel | null {
  if (isValueBand(fields.value_band)) return fields.value_band
  const percent = valuePercent(fields)
  return percent === null ? null : scoreLevel(percent)
}

/** 高价值判断：优先 value_band === high，无 value_band 时回退显示分 ≥80 */
export function isHighValue(fields: ValueScoreFields): boolean {
  if (isValueBand(fields.value_band)) return fields.value_band === 'high'
  return valueLevel(fields) === 'high'
}

/**
 * 列表接口没有结构化 extractions，只有 relevance_reason（AI 摘要句）。
 * 高价值时把它作为「关键要素摘要」展示；非高价值返回空串，避免误导用户。
 */
export function highValueSummary(
  fields: ValueScoreFields,
  reason: string | null | undefined,
): string {
  const text = (reason ?? '').trim()
  return text && isHighValue(fields) ? text : ''
}

/** @deprecated 旧版 min_relevance 过滤阈值；新接口请使用服务端 value_band=high */
export const HIGH_RELEVANCE_FILTER_SCORE = 0.795

/** @deprecated 使用 isHighValue({ relevance_score: score }) */
export function isHighRelevance(score: number | null | undefined): boolean {
  return isHighValue({ relevance_score: score })
}

/** @deprecated 使用 highValueSummary({ relevance_score: score }, reason) */
export function highRelevanceSummary(
  score: number | null | undefined,
  reason: string | null | undefined,
): string {
  return highValueSummary({ relevance_score: score }, reason)
}
