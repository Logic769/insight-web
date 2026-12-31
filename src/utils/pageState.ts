import { HttpError, isCanceledError } from '@/api/http'

/** WP7 统一页面状态模型：所有页面/区块的 data-state 使用同一组值 */
export type PageState =
  'initialLoading' | 'refreshing' | 'loaded' | 'empty' | 'partial' | 'error' | 'forbidden'

/** 仅按结构化 HTTP 状态判断权限态，不依赖本地化文案 */
export function forbiddenStatusOf(error: unknown): 401 | 403 | 0 {
  if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
    return error.status
  }
  return 0
}

export function forbiddenMessage(status: 401 | 403, scope: string): string {
  return status === 401 ? '登录状态已失效，请重新登录' : `当前账号无权访问${scope}，请联系管理员`
}

export function forbiddenHint(status: 401 | 403 | 0): string {
  if (status === 401) return '请重新登录后重试。'
  if (status === 403) return '请联系管理员开通相应权限。'
  return ''
}

export function isCanceled(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || isCanceledError(error)
}
