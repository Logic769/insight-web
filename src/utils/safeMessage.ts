/** 页面统一 user-safe 文案过滤：显式内部信息（traceback/堆栈/SQL/provider/内部 URL/密钥特征）不透出。 */
const UNSAFE_PATTERN =
  /(traceback|stack\s*trace|\bat\s+(?:[\w.$<>]+\s*\([^)]*:\d+(?::\d+)?\)|[\w.$<>]+:\d+(?::\d+)?)|File\s+"[^"]+",\s*line\s+\d+|\bsql\b|sqlite|provider|https?:\/\/|file:\/\/|\/v1\/|api[_-]?key|bearer\s+|token=|password=|\b(?:SELECT|INSERT|UPDATE|DELETE|DROP)\s+|\b(?:Error|Exception|[A-Z][A-Za-z0-9_]*(?:Error|Exception)):)/i

const SAFE_TRACE_ID = /^[A-Za-z0-9._:-]{1,64}$/

/** 只接受短且字符集受限的请求编号，防止把任意服务端文本/敏感内容当 trace 展示。 */
export function safeTraceId(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  return SAFE_TRACE_ID.test(value) ? value : ''
}

export function withTraceId(message: string, traceId: unknown): string {
  const id = safeTraceId(traceId)
  if (!id || message.includes(id)) return message
  return `${message}（请求编号：${id}）`
}

export function userSafeMessage(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const text = raw.trim()
  if (!text) return fallback
  if (UNSAFE_PATTERN.test(text)) return fallback
  return text
}

/** 从任意错误对象提取可展示文案：先过 userSafeMessage，不安全/为空时回退安全映射文案；带去安全的请求编号。 */
export function safeErrorText(error: unknown, fallback: string): string {
  if (typeof error === 'string') return userSafeMessage(error, fallback)
  if (error && typeof error === 'object') {
    let message = fallback
    if ('message' in error) {
      message = userSafeMessage((error as { message?: unknown }).message, fallback)
    }
    return withTraceId(message, (error as { traceId?: unknown }).traceId)
  }
  return fallback
}
