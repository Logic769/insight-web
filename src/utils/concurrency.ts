/**
 * 有界并发执行（保持输入顺序）：用于收藏批量取消等写操作，避免一次点击打爆后端/触发限流。
 * worker 抛出的异常会原样拒绝整个 Promise（调用方需自行 catch 成结果）；并发数至少为 1。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const size = Math.max(1, Math.floor(limit))
  const results = new Array<R>(items.length)
  let next = 0
  async function runWorker(): Promise<void> {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await worker(items[index]!, index)
    }
  }
  const workers = Array.from({ length: Math.min(size, items.length) }, () => runWorker())
  await Promise.all(workers)
  return results
}
