import { HttpError } from './http'

export interface SharedRequestOptions {
  /** 调用者各自的取消信号：只影响该调用者自己的等待，不绑定共享底层请求 */
  signal?: AbortSignal
}

export interface SharedRequest<T> {
  /**
   * 共享一次在飞请求：并发调用复用底层 fetch；每个调用者独立等待。
   * - 某个调用者 signal abort：仅该调用者以取消错误拒绝；其余调用者继续等待；
   * - 所有调用者都 abort：取消底层 controller，释放网络请求；
   * - fresh=true：为本次调用创建新一代底层请求，不取消旧调用者（旧响应仍可返回旧调用者，但不写新缓存）。
   */
  run(options?: SharedRequestOptions & { fresh?: boolean }): Promise<T>
  /** 丢弃当前共享句柄（不取消在途请求）：旧调用者仍可随后得到结果，但不再被新调用复用 */
  detach(): void
  /** 取消当前共享请求：所有等待者以取消错误拒绝，并中止底层请求 */
  cancel(): void
  /** 当前是否有共享在飞句柄（仅用于测试/调试） */
  isInflight(): boolean
}

function canceledError(): HttpError {
  return new HttpError(0, '请求已取消', { machineCode: 'canceled', retryable: false })
}

interface Waiter<T> {
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

interface Entry<T> {
  controller: AbortController
  promise: Promise<T>
  waiters: Set<Waiter<T>>
}

/**
 * 共享幂等 GET 的并发合并与取消作用域（M-1 修复）：
 * 底层 fetch 不再绑定首个调用者的 signal，避免一个页面的卸载取消连带打断其它调用者。
 */
export function createSharedRequest<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
): SharedRequest<T> {
  let current: Entry<T> | null = null

  function createEntry(): Entry<T> {
    const controller = new AbortController()
    let promise: Promise<T>
    try {
      promise = Promise.resolve(fetcher(controller.signal))
    } catch (error) {
      promise = Promise.reject(error)
    }
    const entry: Entry<T> = { controller, promise, waiters: new Set() }
    const settle = (fn: (waiter: Waiter<T>) => void): void => {
      if (current === entry) current = null
      const waiters = [...entry.waiters]
      entry.waiters.clear()
      for (const waiter of waiters) fn(waiter)
    }
    promise.then(
      (value) => settle((waiter) => waiter.resolve(value)),
      (error) => settle((waiter) => waiter.reject(error)),
    )
    // 所有等待者提前取消后底层可能稍后才 reject：吞掉未处理拒绝，避免 unhandledrejection
    promise.catch(() => undefined)
    return entry
  }

  function waitFor(entry: Entry<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const cleanup = (): void => {
        if (signal) signal.removeEventListener('abort', onAbort)
      }
      const waiter: Waiter<T> = {
        resolve: (value) => {
          if (settled) return
          settled = true
          cleanup()
          resolve(value)
        },
        reject: (error) => {
          if (settled) return
          settled = true
          cleanup()
          reject(error)
        },
      }
      const onAbort = (): void => {
        if (settled) return
        settled = true
        cleanup()
        // 仅移除自己这个等待者：其它调用者仍保持共享请求
        if (entry.waiters.delete(waiter)) {
          reject(canceledError())
          if (entry.waiters.size === 0) {
            // 所有调用者都取消了：才取消底层请求
            if (current === entry) current = null
            entry.controller.abort()
          }
        }
      }
      entry.waiters.add(waiter)
      if (signal) signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  function run(options: SharedRequestOptions & { fresh?: boolean } = {}): Promise<T> {
    const { signal, fresh = false } = options
    if (signal?.aborted) return Promise.reject(canceledError())
    if (fresh || !current) {
      // fresh 不取消旧 entry：旧调用者仍可拿到自己的结果；current 指向新一代，旧响应不会写新缓存
      current = createEntry()
    }
    return waitFor(current, signal)
  }

  function detach(): void {
    current = null
  }

  function cancel(): void {
    const entry = current
    if (!entry) return
    current = null
    const waiters = [...entry.waiters]
    entry.waiters.clear()
    for (const waiter of waiters) waiter.reject(canceledError())
    entry.controller.abort()
  }

  return {
    run,
    detach,
    cancel,
    isInflight: () => current !== null,
  }
}
