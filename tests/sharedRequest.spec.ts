import { describe, expect, it, vi } from 'vitest'
import { createSharedRequest } from '@/api/sharedRequest'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('createSharedRequest', () => {
  it('并发调用共享一次底层 fetch，各自得到结果', async () => {
    const d = deferred<string>()
    const fetcher = vi.fn(() => d.promise)
    const shared = createSharedRequest(fetcher)
    const p1 = shared.run()
    const p2 = shared.run()
    expect(shared.isInflight()).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    d.resolve('ok')
    await expect(Promise.all([p1, p2])).resolves.toEqual(['ok', 'ok'])
    expect(shared.isInflight()).toBe(false)
  })

  it('一个调用者取消只影响自己，不中止底层请求；剩余调用者正常完成', async () => {
    const d = deferred<string>()
    let underlyingSignal: AbortSignal | undefined
    const shared = createSharedRequest((signal) => {
      underlyingSignal = signal
      return d.promise
    })
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = shared.run({ signal: c1.signal })
    const p2 = shared.run({ signal: c2.signal })
    c1.abort()
    await expect(p1).rejects.toMatchObject({
      status: 0,
      machineCode: 'canceled',
      message: '请求已取消',
    })
    expect(underlyingSignal?.aborted).toBe(false)
    d.resolve('still-ok')
    await expect(p2).resolves.toBe('still-ok')
    expect(underlyingSignal?.aborted).toBe(false)
  })

  it('所有调用者都取消时才中止底层请求；之后可重新发起', async () => {
    const d = deferred<string>()
    let underlyingSignal: AbortSignal | undefined
    let calls = 0
    const shared = createSharedRequest((signal) => {
      calls += 1
      underlyingSignal = signal
      return calls === 1 ? d.promise : Promise.resolve('fresh')
    })
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = shared.run({ signal: c1.signal })
    const p2 = shared.run({ signal: c2.signal })
    c1.abort()
    await expect(p1).rejects.toMatchObject({ machineCode: 'canceled' })
    expect(underlyingSignal?.aborted).toBe(false)
    c2.abort()
    await expect(p2).rejects.toMatchObject({ machineCode: 'canceled' })
    expect(underlyingSignal?.aborted).toBe(true)
    expect(shared.isInflight()).toBe(false)
    await expect(shared.run()).resolves.toBe('fresh')
    expect(calls).toBe(2)
  })

  it('已取消的 signal 直接拒绝且不发起底层请求', async () => {
    const fetcher = vi.fn(async () => 'ok')
    const shared = createSharedRequest(fetcher)
    const c = new AbortController()
    c.abort()
    await expect(shared.run({ signal: c.signal })).rejects.toMatchObject({
      machineCode: 'canceled',
    })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('底层失败传给所有等待者并清理共享句柄，下次可重试', async () => {
    const d = deferred<string>()
    const shared = createSharedRequest(
      vi.fn().mockReturnValueOnce(d.promise).mockResolvedValueOnce('retry-ok'),
    )
    const p1 = shared.run()
    const p2 = shared.run()
    d.reject(new Error('boom'))
    await expect(p1).rejects.toThrow('boom')
    await expect(p2).rejects.toThrow('boom')
    expect(shared.isInflight()).toBe(false)
    await expect(shared.run()).resolves.toBe('retry-ok')
  })

  it('fresh 创建新一代请求且不取消旧调用者；旧响应只返回旧调用者', async () => {
    const oldDeferred = deferred<string>()
    const newDeferred = deferred<string>()
    let calls = 0
    const signals: Array<AbortSignal | undefined> = []
    const shared = createSharedRequest((signal) => {
      calls += 1
      signals.push(signal)
      return calls === 1 ? oldDeferred.promise : newDeferred.promise
    })
    const oldCall = shared.run()
    const newCall = shared.run({ fresh: true })
    expect(calls).toBe(2)
    newDeferred.resolve('new-value')
    await expect(newCall).resolves.toBe('new-value')
    expect(signals[0]?.aborted).toBe(false)
    oldDeferred.resolve('old-value')
    await expect(oldCall).resolves.toBe('old-value')
  })

  it('detach 丢弃共享句柄但不影响旧等待者；cancel 拒绝全部等待者并中止底层', async () => {
    const d1 = deferred<string>()
    const d2 = deferred<string>()
    let calls = 0
    const signals: Array<AbortSignal | undefined> = []
    const shared = createSharedRequest((signal) => {
      calls += 1
      signals.push(signal)
      return calls === 1 ? d1.promise : d2.promise
    })
    const oldCall = shared.run()
    shared.detach()
    expect(shared.isInflight()).toBe(false)
    const newCall = shared.run()
    expect(calls).toBe(2)
    d1.resolve('old')
    await expect(oldCall).resolves.toBe('old')

    shared.cancel()
    await expect(newCall).rejects.toMatchObject({ machineCode: 'canceled' })
    expect(signals[1]?.aborted).toBe(true)
    expect(shared.isInflight()).toBe(false)
    shared.cancel() // 幂等
  })

  it('fetcher 同步抛错时转为失败结果并清理句柄', async () => {
    const shared = createSharedRequest<string>(() => {
      throw new Error('sync boom')
    })
    await expect(shared.run()).rejects.toThrow('sync boom')
    expect(shared.isInflight()).toBe(false)
  })
})
