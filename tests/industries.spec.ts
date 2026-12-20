/**
 * 单元测试：src/api/industries.ts
 *
 * 行业候选取自后端受控词表（app/vocab/industries.json），前端不写死；
 * 缓存与在飞请求合并的行为必须与 sources 一致，否则同一屏会发两次请求。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { http } from '@/api/http'
import { listIndustries, resetIndustryCache, type IndustryStat } from '@/api/industries'

const ITEMS: IndustryStat[] = [
  {
    id: 'next_gen_it',
    name: '新一代信息技术',
    description: '集成电路、人工智能、软件与信息服务',
    keywords: ['人工智能', '集成电路'],
    article_count: 112,
  },
  {
    id: 'other',
    name: '其他',
    description: '未归入受控行业的公告',
    keywords: [],
    article_count: 176,
  },
]

beforeEach(() => {
  vi.restoreAllMocks()
  resetIndustryCache()
})

describe('listIndustries', () => {
  it('加载并缓存，第二次不再请求', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: ITEMS })
    await expect(listIndustries()).resolves.toEqual(ITEMS)
    await expect(listIndustries()).resolves.toEqual(ITEMS)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith('/v1/industries')
  })

  it('force=true 绕过缓存重新取数', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: ITEMS })
    await listIndustries()
    await listIndustries(true)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('data 缺失时退回空数组', async () => {
    vi.spyOn(http, 'get').mockResolvedValue({} as { data: IndustryStat[] })
    await expect(listIndustries()).resolves.toEqual([])
  })

  it('并发调用共用同一个在飞请求', async () => {
    const spy = vi.spyOn(http, 'get').mockResolvedValue({ data: ITEMS })
    const [a, b] = await Promise.all([listIndustries(), listIndustries()])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(a).toEqual(b)
  })

  it('请求失败不写缓存，下次还能重试', async () => {
    const spy = vi
      .spyOn(http, 'get')
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ data: ITEMS })
    await expect(listIndustries()).rejects.toThrow('boom')
    await expect(listIndustries()).resolves.toEqual(ITEMS)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('force=true 时迟到的旧响应不覆盖新缓存', async () => {
    let resolveOld!: (value: { data: IndustryStat[] }) => void
    let resolveNew!: (value: { data: IndustryStat[] }) => void
    const spy = vi
      .spyOn(http, 'get')
      .mockReturnValueOnce(new Promise((resolve) => (resolveOld = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (resolveNew = resolve)))

    const oldCall = listIndustries()
    const newCall = listIndustries(true)
    const fresh = [{ ...ITEMS[0]!, article_count: 999 }]
    resolveNew({ data: fresh })
    await expect(newCall).resolves.toEqual(fresh)
    resolveOld({ data: ITEMS })
    await oldCall
    // 缓存里必须是最新一代的结果，而不是迟到的旧响应
    await expect(listIndustries()).resolves.toEqual(fresh)
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
