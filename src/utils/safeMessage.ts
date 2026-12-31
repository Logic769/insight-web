/** 页面统一 user-safe 文案过滤：显式内部信息（traceback/SQL/provider/内部 URL/密钥特征）不透出。 */
const UNSAFE_PATTERN =
  /(traceback|stack\s*trace|\bsql\b|sqlite|provider|https?:\/\/|file:\/\/|\/v1\/|api[_-]?key|bearer\s+|token=)/i

export function userSafeMessage(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const text = raw.trim()
  if (!text) return fallback
  if (UNSAFE_PATTERN.test(text)) return fallback
  return text
}
