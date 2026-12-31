/**
 * 单元测试：src/api/sources.ts
 *
 * 来源列表是全站筛选器的基础：缓存策略错了会让用户点了「刷新」仍看到旧站点，
 * 并发请求不收口则同一屏会打两次接口。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { http } from '@/api/http'
import { listSources, resetSourceCache, sourceFilterOf, type SourceStat } from '@/api/sources'

const SAMPLE: SourceStat[] = [
  {
    source: 'ctp_kjb',
    count: 235,
    avg_confidence: 0.829,
    latest_published_at: '2026-11-13T04:04:04Z',
  },
  {
    source: 'shpolicy_ssme',
    count: 196,
    avg_confidence: 0.864,
    latest_published_at: '2026-11-10T04:00:00Z',
  },
]

describe('listSources', () => {
  beforeEach(() => {
    resetSourceCache()
  })

  it('返回后端给的来源统计', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: SAMPLE })
    await expect(listSources()).resolves.toEqual(SAMPLE)
    expect(spy).toHaveBeenCalledWith('/v1/sources', { signal: expect.any(AbortSignal) })
  })

  it('命中缓存后不再请求后端', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: SAMPLE })
    await listSources()
    await listSources()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('force=true 会重新请求，保证「刷新数据」能拿到新来源', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: SAMPLE })
    await listSources()
    await listSources(true)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('并发调用共用同一个在飞请求', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: SAMPLE })
    const [a, b] = await Promise.all([listSources(), listSources()])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(a).toEqual(b)
  })

  it('请求失败不写缓存，下次还能重试', async () => {
    const spy = vi
      .spyOn(http, 'get')
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ data: SAMPLE })
    await expect(listSources()).rejects.toThrow('boom')
    await expect(listSources()).resolves.toEqual(SAMPLE)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('data 缺失时退回空数组，不把 undefined 当列表', async () => {
    vi.spyOn(http, 'get').mockResolvedValue({} as { data: SourceStat[] })
    await expect(listSources()).resolves.toEqual([])
  })

  it('force=true 时迟到的旧响应不覆盖新缓存，也不清掉新请求句柄', async () => {
    let resolveOld!: (value: { data: SourceStat[] }) => void
    let resolveNew!: (value: { data: SourceStat[] }) => void
    const spy = vi
      .spyOn(http, 'get')
      .mockReturnValueOnce(new Promise((resolve) => (resolveOld = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (resolveNew = resolve)))

    const oldCall = listSources()
    const newCall = listSources(true)
    const fresh = [{ ...SAMPLE[0]!, count: 999 }]
    resolveNew({ data: fresh })
    await expect(newCall).resolves.toEqual(fresh)
    resolveOld({ data: SAMPLE })
    await oldCall
    await expect(listSources()).resolves.toEqual(fresh)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('M-1：首个调用者取消不影响第二个调用者，也不中止共享底层请求', async () => {
    let resolveFetch!: (value: { data: SourceStat[] }) => void
    let underlyingSignal: AbortSignal | undefined
    const spy = vi.spyOn(http, 'get').mockImplementation(((
      _path: string,
      options?: { signal?: AbortSignal },
    ) => {
      underlyingSignal = options?.signal
      return new Promise((resolve) => {
        resolveFetch = resolve
      })
    }) as never)
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = listSources(false, { signal: c1.signal })
    const p2 = listSources(false, { signal: c2.signal })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(underlyingSignal).toBeInstanceOf(AbortSignal)

    c1.abort()
    await expect(p1).rejects.toMatchObject({ status: 0, machineCode: 'canceled' })
    expect(underlyingSignal?.aborted).toBe(false)

    resolveFetch({ data: SAMPLE })
    await expect(p2).resolves.toEqual(SAMPLE)
    expect(underlyingSignal?.aborted).toBe(false)
    // 结果已写入缓存，后续调用不再请求
    await expect(listSources()).resolves.toEqual(SAMPLE)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('M-1：所有调用者都取消时才中止底层请求，随后可重新发起', async () => {
    let underlyingSignal: AbortSignal | undefined
    const spy = vi
      .spyOn(http, 'get')
      .mockImplementationOnce(((_path: string, options?: { signal?: AbortSignal }) => {
        underlyingSignal = options?.signal
        return new Promise(() => {})
      }) as never)
      .mockResolvedValueOnce({ data: SAMPLE })
    const c1 = new AbortController()
    const c2 = new AbortController()
    const p1 = listSources(false, { signal: c1.signal })
    const p2 = listSources(false, { signal: c2.signal })
    c1.abort()
    await expect(p1).rejects.toMatchObject({ machineCode: 'canceled' })
    expect(underlyingSignal?.aborted).toBe(false)
    c2.abort()
    await expect(p2).rejects.toMatchObject({ machineCode: 'canceled' })
    expect(underlyingSignal?.aborted).toBe(true)
    await expect(listSources()).resolves.toEqual(SAMPLE)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('M-1：已取消的 signal 不发请求', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: SAMPLE })
    const c = new AbortController()
    c.abort()
    await expect(listSources(false, { signal: c.signal })).rejects.toMatchObject({
      machineCode: 'canceled',
    })
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('sourceFilterOf', () => {
  it('优先返回后端给的 source_filter，缺失时退回 source', () => {
    expect(sourceFilterOf({ source: '', source_filter: '__unlabeled__' })).toBe('__unlabeled__')
    expect(sourceFilterOf({ source: 'ctp_kjb' })).toBe('ctp_kjb')
    expect(sourceFilterOf({ source: 'ctp_kjb', source_filter: '' })).toBe('ctp_kjb')
  })
})
