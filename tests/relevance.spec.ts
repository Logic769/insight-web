/**
 * 单测：文章价值分的展示规则（value-v2）。
 *
 * 锁定客户端取分口径：value_score 优先、缺失回退 relevance_score；
 * 档位优先 value_band、缺失按四舍五入后 ≥80/≥60；高价值优先 value_band=high。
 */
import { describe, expect, it } from 'vitest'
import {
  HIGH_RELEVANCE_FILTER_SCORE,
  highRelevanceSummary,
  highValueSummary,
  isHighRelevance,
  isHighValue,
  isValueBand,
  resolveValueScore,
  valueLevel,
  valuePercent,
} from '@/utils/relevance'

describe('resolveValueScore', () => {
  it('优先 value_score，缺失时回退 relevance_score', () => {
    expect(resolveValueScore({ value_score: 0.82, relevance_score: 0.5 })).toBe(0.82)
    expect(resolveValueScore({ value_score: null, relevance_score: 0.66 })).toBe(0.66)
    expect(resolveValueScore({ relevance_score: 0.66 })).toBe(0.66)
  })

  it('0 是合法价值分，不当作缺失', () => {
    expect(resolveValueScore({ value_score: 0, relevance_score: 0.9 })).toBe(0)
  })

  it('都缺失或非法时返回 null', () => {
    expect(resolveValueScore({})).toBeNull()
    expect(resolveValueScore({ value_score: null, relevance_score: null })).toBeNull()
    expect(resolveValueScore({ value_score: Number.NaN, relevance_score: Number.NaN })).toBeNull()
  })
})

describe('valuePercent / valueLevel', () => {
  it('价值分 0-1 换算成四舍五入后的 0-100 整数并夹紧边界', () => {
    expect(valuePercent({ value_score: 0.82 })).toBe(82)
    expect(valuePercent({ value_score: 0.795 })).toBe(80)
    expect(valuePercent({ value_score: 0.794 })).toBe(79)
    expect(valuePercent({ value_score: 1.2 })).toBe(100)
    expect(valuePercent({ value_score: -0.2 })).toBe(0)
    expect(valuePercent({ relevance_score: 0.66 })).toBe(66)
    expect(valuePercent({})).toBeNull()
  })

  it('档位优先 value_band，即使与分数阈值不一致也以服务端档位为准', () => {
    expect(valueLevel({ value_score: 0.95, value_band: 'medium' })).toBe('medium')
    expect(valueLevel({ value_score: 0.2, value_band: 'high' })).toBe('high')
  })

  it('value_band 缺失时按四舍五入后 ≥80/≥60 分档', () => {
    expect(valueLevel({ value_score: 0.8 })).toBe('high')
    expect(valueLevel({ value_score: 0.795 })).toBe('high')
    expect(valueLevel({ value_score: 0.794 })).toBe('medium')
    expect(valueLevel({ value_score: 0.6 })).toBe('medium')
    expect(valueLevel({ value_score: 0.595 })).toBe('medium')
    expect(valueLevel({ value_score: 0.594 })).toBe('low')
    expect(valueLevel({})).toBeNull()
  })
})

describe('isHighValue', () => {
  it('优先 value_band === high', () => {
    expect(isHighValue({ value_band: 'high', value_score: 0.1 })).toBe(true)
    expect(isHighValue({ value_band: 'medium', value_score: 0.95 })).toBe(false)
    expect(isHighValue({ value_band: 'low', value_score: 0.95 })).toBe(false)
  })

  it('value_band 缺失时回退显示分 ≥80', () => {
    expect(isHighValue({ value_score: 0.8 })).toBe(true)
    expect(isHighValue({ relevance_score: 0.795 })).toBe(true)
    expect(isHighValue({ relevance_score: 0.794 })).toBe(false)
    expect(isHighValue({ value_score: 0.5 })).toBe(false)
  })

  it('空值不当作高价值', () => {
    expect(isHighValue({})).toBe(false)
    expect(isHighValue({ value_score: null, relevance_score: null })).toBe(false)
    expect(isHighValue({ value_score: Number.NaN })).toBe(false)
  })
})

describe('highValueSummary', () => {
  it('高价值（按 value_band 或回退分数）返回去除首尾空白的摘要', () => {
    expect(
      highValueSummary({ value_band: 'high', value_score: 0.3 }, '  截止 2026-11-30。  '),
    ).toBe('截止 2026-11-30。')
    expect(highValueSummary({ relevance_score: 0.9 }, '含截止时间')).toBe('含截止时间')
  })

  it('非高价值或没有摘要时返回空串', () => {
    expect(highValueSummary({ value_band: 'medium', value_score: 0.99 }, '一般性政策动态。')).toBe(
      '',
    )
    expect(highValueSummary({ value_score: 0.5 }, '一般性政策动态。')).toBe('')
    expect(highValueSummary({ value_band: 'high' }, null)).toBe('')
    expect(highValueSummary({ value_band: 'high' }, '   ')).toBe('')
  })
})

describe('旧版兼容导出与档位校验', () => {
  it('isHighRelevance / highRelevanceSummary 仍按旧分数口径工作', () => {
    expect(HIGH_RELEVANCE_FILTER_SCORE).toBe(0.795)
    expect(isHighRelevance(0.795)).toBe(true)
    expect(isHighRelevance(0.794)).toBe(false)
    expect(isHighRelevance(null)).toBe(false)
    expect(highRelevanceSummary(0.9, ' 摘要 ')).toBe('摘要')
    expect(highRelevanceSummary(0.5, '摘要')).toBe('')
    expect(highRelevanceSummary(0.9, null)).toBe('')
  })

  it('isValueBand 只接受 high/medium/low', () => {
    expect(isValueBand('high')).toBe(true)
    expect(isValueBand('medium')).toBe(true)
    expect(isValueBand('low')).toBe(true)
    expect(isValueBand('other')).toBe(false)
    expect(isValueBand(null)).toBe(false)
    expect(isValueBand(undefined)).toBe(false)
  })
})
