/**
 * 通用格式化工具。
 *
 * 集中放在 src/utils 下（规范 2.2.1（四）1 要求 src 按 api / assets / components /
 * views / router / store / utils / styles 分层），避免各视图里各写一份 formatDate：
 * 同一篇文章在不同页面上出现过 "2026-11-13"、"2026-11-13 21:00"、"暂无日期"
 * 三种呈现，就是各写一份的直接后果。
 */

/**
 * 带显式时区后缀（Z 或 ±HH:MM）的时间戳才是绝对时刻，需要换算到本地时区显示；
 * 不带后缀的（"2026-11-13 21:00:00"）是站点墙钟，按字面日期显示、不做换算。
 */
const ZONED_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i

function parseZoned(value: string): Date | null {
  if (!ZONED_RE.test(value.trim())) return null
  const parsed = new Date(value.trim().replace(' ', 'T'))
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function localDateString(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

function localDateTimeString(date: Date): string {
  return `${localDateString(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 把 "2026-11-13T21:00:00" / "2026-11-13 21:00:00" 格式化成 "YYYY-MM-DD" */
export function formatDate(value: string | null | undefined): string {
  const text = value?.trim()
  if (!text) return '暂无日期'
  return text.replace('T', ' ').slice(0, 10)
}

/**
 * 发布时间的展示值：与后端 _DAY_EXPR 同口径，优先站点墙钟 published_at，
 * 历史行缺失时回退绝对时刻 published_at_utc（换算成本地时间）。
 */
export function displayPublishedAt(
  publishedAt: string | null | undefined,
  publishedAtUtc: string | null | undefined,
): string | null {
  const local = publishedAt?.trim()
  if (local) return local
  const utc = publishedAtUtc?.trim()
  if (!utc) return null
  return parseZoned(utc) ? localDateTimeString(parseZoned(utc) as Date) : utc
}

/** 带时分的日期，用于详情页（站点墙钟，不做时区换算） */
export function formatDateTime(value: string | null | undefined): string {
  const text = value?.trim()
  if (!text) return '暂无日期'
  return text.replace('T', ' ').slice(0, 16)
}

/**
 * 把带时区后缀的绝对时刻（后端 UTC 的 created_at / last_login_at / 操作日志时间）
 * 换算成本地时间显示；不带时区的墙钟串按 formatDateTime 原样显示。
 */
export function formatLocalDateTime(value: string | null | undefined): string {
  const text = value?.trim()
  if (!text) return '暂无日期'
  const zoned = parseZoned(text)
  return zoned ? localDateTimeString(zoned) : formatDateTime(text)
}

/** 相对时间：3 分钟前 / 2 小时前 / 昨天 / 具体日期。用于列表与浏览历史 */
export function formatRelativeTime(
  value: string | null | undefined,
  now: Date = new Date(),
): string {
  const text = value?.trim()
  if (!text) return '暂无日期'
  // 后端给的是 "YYYY-MM-DD HH:MM:SS"（无时区后缀），Safari 不接受空格分隔，
  // 统一换成 ISO 的 T 再解析；解析失败就退回绝对日期，不抛错。
  const parsed = new Date(text.replace(' ', 'T'))
  if (Number.isNaN(parsed.getTime())) return formatDate(text)

  const diffMs = now.getTime() - parsed.getTime()
  if (diffMs < 0) {
    return parseZoned(text) ? localDateString(parsed) : formatDate(text)
  }

  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟前'

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours + ' 小时前'

  // 超过 24 小时按自然日算：昨天 = 本地日历日相差 1 天，而不是「满 24 小时」
  const dayMs = 24 * 60 * 60 * 1000
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const targetStart = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime()
  const calendarDays = Math.round((todayStart - targetStart) / dayMs)
  if (calendarDays === 1) return '昨天'
  if (calendarDays > 1 && calendarDays < 7) return calendarDays + ' 天前'

  // 绝对日期：带时区后缀的 UTC 时间先换算成本地日期，否则东八区凌晨会少一天
  return parseZoned(text) ? localDateString(parsed) : formatDate(text)
}

/**
 * 分值（价值分/置信度）0-1 -> 0-100 的整数。
 * 规范要求 0-100 分且按绿≥80 / 黄≥60 / 红<60 分色。
 */
export function scoreToPercent(score: number | null | undefined): number | null {
  if (score === null || score === undefined || Number.isNaN(score)) return null
  const clamped = Math.min(1, Math.max(0, score))
  return Math.round(clamped * 100)
}

/** 分数档位，对应规范里的三级色 */
export type ScoreLevel = 'high' | 'medium' | 'low'

export function scoreLevel(percent: number): ScoreLevel {
  if (percent >= 80) return 'high'
  if (percent >= 60) return 'medium'
  return 'low'
}

/** 毫秒 -> "123 毫秒" / "1.2 秒"，用于搜索耗时展示 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 1000) return Math.round(ms) + ' 毫秒'
  return (ms / 1000).toFixed(1) + ' 秒'
}

/** 把数字按千分位分组，统计卡片用 */
export function formatNumber(value: number): string {
  return value.toLocaleString('zh-CN')
}

/** 截断长文本，超出补省略号（卡片标题最多 2 行，这里只做兜底） */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, max) + '…'
}
