import { describe, expect, it } from 'vitest'
import { mapWithConcurrency } from '@/utils/concurrency'

describe('mapWithConcurrency', () => {
  it('保持输入顺序并在并发上限内执行', async () => {
    const items = [1, 2, 3, 4, 5, 6, 7, 8]
    let active = 0
    let peak = 0
    const gates: Array<() => void> = []
    const promise = mapWithConcurrency(items, 3, async (item) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise<void>((resolve) => gates.push(resolve))
      active -= 1
      return item * 10
    })
    await Promise.resolve()
    expect(peak).toBeLessThanOrEqual(3)
    while (gates.length) {
      const release = gates.shift()
      release?.()
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await expect(promise).resolves.toEqual([10, 20, 30, 40, 50, 60, 70, 80])
    expect(peak).toBe(3)
  })

  it('limit 小于 1 时按 1 处理；空数组不发任务', async () => {
    const calls: number[] = []
    await mapWithConcurrency([], 0, async (item: number) => {
      calls.push(item)
      return item
    })
    expect(calls).toEqual([])
    await expect(mapWithConcurrency([1, 2], 0, async (item) => item + 1)).resolves.toEqual([2, 3])
  })
})
