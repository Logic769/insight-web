/** 服务端 Retry-After 等待时间工具：429/503/504 等按服务端要求等待，并做有界上限。 */
export const RETRY_AFTER_MAX_MS = 30 * 60 * 1000

export interface RetryAfterShape {
  status?: unknown
  retryAfterSeconds?: unknown
  retryAfterAt?: unknown
}

/** 从错误对象提取服务端等待毫秒数（不截断）；没有可用的 Retry-After 返回 null。 */
export function rawRetryAfterMs(error: unknown, nowMs: number = Date.now()): number | null {
  if (!error || typeof error !== 'object') return null
  const shape = error as RetryAfterShape
  const status = shape.status
  // 仅对限流/暂时不可用状态服从服务端等待；其它错误不延迟正常刷新节奏
  if (
    typeof status === 'number' &&
    status !== 429 &&
    status !== 503 &&
    status !== 504
  ) {
    return null
  }
  if (
    typeof shape.retryAfterSeconds === 'number' &&
    Number.isFinite(shape.retryAfterSeconds) &&
    shape.retryAfterSeconds >= 0
  ) {
    return Math.round(shape.retryAfterSeconds * 1000)
  }
  if (typeof shape.retryAfterAt === 'string' && shape.retryAfterAt.trim() !== '') {
    const parsed = Date.parse(shape.retryAfterAt)
    if (Number.isFinite(parsed)) return Math.max(0, parsed - nowMs)
  }
  return null
}

/** 有界等待毫秒数：默认上限 30 分钟；无 Retry-After 返回 null。 */
export function retryAfterDelayMs(
  error: unknown,
  options: { maxMs?: number; nowMs?: number } = {},
): number | null {
  const raw = rawRetryAfterMs(error, options.nowMs)
  if (raw === null) return null
  const maxMs = options.maxMs ?? RETRY_AFTER_MAX_MS
  return Math.min(Math.max(0, raw), Math.max(0, maxMs))
}
