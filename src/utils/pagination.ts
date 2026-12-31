/** 分页口径（WP9 v2 契约）：exact 或 lower_bound；旧值 candidate 仅作为 lower_bound 兼容别名。 */
export type TotalScope = 'exact' | 'lower_bound'

export function normalizeTotalScope(raw: unknown): TotalScope | undefined {
  if (raw === 'exact') return 'exact'
  if (raw === 'lower_bound' || raw === 'candidate') return 'lower_bound'
  // 未知/缺失口径：未知值保守按 lower_bound；缺失返回 undefined，但展示函数仍按“至少/总数未确认”保守处理，不宣称精确总数
  if (typeof raw === 'string' && raw.trim() !== '') return 'lower_bound'
  return undefined
}

export function totalScopeIsLowerBound(raw: unknown): boolean {
  // WP9 legacy_missing_scope：缺失/未知 scope 时新客户端不得宣称精确总数
  return normalizeTotalScope(raw) !== 'exact'
}

export function isMissingTotalScope(raw: unknown): boolean {
  return raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')
}

/** 带口径的总数文案：exact 才显示“共 N 条”；lower_bound 显示“至少 N 条”；缺失 scope 明示总数未确认 */
export function formatTotalLabel(total: number, rawScope?: unknown): string {
  if (rawScope === 'exact') return `共 ${total} 条`
  if (isMissingTotalScope(rawScope)) return `至少 ${total} 条（总数未确认）`
  return `至少 ${total} 条`
}
