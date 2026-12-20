/**
 * localStorage 键集中登记。
 *
 * 键名散落在各组件里时，改一次命名就得全仓搜索、漏一个就变成两套数据；
 * 集中在这里还能一眼看出前端到底持久化了哪些东西（隐私与安全评审会问）。
 */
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

/** 已迁移到后端、只剩清理价值的旧键 */
export const LEGACY_STORAGE_KEYS = [
  STORAGE_KEYS.FAVORITES,
  STORAGE_KEYS.VIEW_HISTORY,
  STORAGE_KEYS.PREFERENCES,
] as const
