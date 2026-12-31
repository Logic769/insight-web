/**
 * localStorage 键集中登记。
 *
 * 键名散落在各组件里时，改一次命名就得全仓搜索、漏一个就变成两套数据；
 * 集中在这里还能一眼看出前端到底持久化了哪些东西（隐私与安全评审会问）。
 */
import { removeKey, removeKeysWithPrefix } from './storage'

export const STORAGE_KEYS = {
  /** 后端会话 Token（Bearer；只存 localStorage，不放 URL） */
  AUTH_TOKEN: 'insight-web.auth.token',
  /** 当前登录用户快照（id/username/display_name/department/role） */
  AUTH_USER: 'insight-web.auth.user',
  /** 登录失败次数与锁定截止时间（按账号隔离）：连续 5 次失败锁 15 分钟（后端 423 时同步到本地展示） */
  AUTH_LOCK: 'insight-web.auth.lock',
  /** 搜索历史，最多 10 条 */
  SEARCH_HISTORY: 'insight-web.search.history',
  /** 旧版本地收藏键（已迁移到后端 /v1/me/favorites；启动时清掉遗留数据） */
  FAVORITES: 'insight-web.favorites',
  /** 旧版本地浏览历史键（已迁移到后端 /v1/me/history；启动时清掉遗留数据） */
  VIEW_HISTORY: 'insight-web.viewHistory',
  /** 旧版本地偏好键（已迁移到后端 /v1/me/preferences；启动时清掉遗留数据） */
  PREFERENCES: 'insight-web.preferences',
} as const

/** 搜索历史按登录用户命名空间隔离；未登录用基础键（与旧版本兼容读取/清理） */
export const SEARCH_HISTORY_PREFIX = `${STORAGE_KEYS.SEARCH_HISTORY}.`

export function searchHistoryKey(userId: number | string | null | undefined): string {
  if (userId === null || userId === undefined || String(userId) === '') {
    return STORAGE_KEYS.SEARCH_HISTORY
  }
  return `${SEARCH_HISTORY_PREFIX}${String(userId)}`
}

/** 退出登录 / 401 / 切换账号时清空所有用户命名空间与旧设备级搜索历史 */
export function clearSearchHistoryStorage(): void {
  removeKey(STORAGE_KEYS.SEARCH_HISTORY)
  removeKeysWithPrefix(SEARCH_HISTORY_PREFIX)
}

/** 已迁移到后端、只剩清理价值的旧键 */
export const LEGACY_STORAGE_KEYS = [
  STORAGE_KEYS.FAVORITES,
  STORAGE_KEYS.VIEW_HISTORY,
  STORAGE_KEYS.PREFERENCES,
] as const
