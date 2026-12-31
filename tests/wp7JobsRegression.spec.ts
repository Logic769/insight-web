import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { HttpError } from '@/api/http'
import { normalizeJob, type Job } from '@/api/jobs'
import { createJobPoller, type JobPollerSnapshot } from '@/composables/useJobPolling'

const getJobMock = vi.fn()
vi.mock('@/api/jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/jobs')>()
  return { ...actual, getJob: (...args: unknown[]) => getJobMock(...args) }
})
import JobsView from '@/views/JobsView.vue'

const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'contract')
function fixtureJob(name: string): Job {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as { data: unknown }
  return normalizeJob(raw.data)
}
const queued = fixtureJob('jobs-queued.json')
const running = fixtureJob('jobs-running-progress.json')
const partial = fixtureJob('jobs-succeeded-partial.json')
const degraded = fixtureJob('jobs-succeeded-degraded.json')
const budgetDeferred = fixtureJob('jobs-budget-deferred.json')
const circuitJob = normalizeJob({
  ...fixtureJob('jobs-queued.json'),
  error: '模型服务熔断冷却中，稍后自动重试',
  error_category: 'circuit_open',
  retry_after_seconds: 45,
  retry_after_at: '2026-12-30T23:05:00Z',
})
const Blank = { template: '<div />' }
function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/login', name: 'login', component: Blank },
      { path: '/jobs', name: 'jobs', component: JobsView },
    ],
  })
}
async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await Promise.resolve()
  await Promise.resolve()
}
async function mountJobs(path = '/jobs?id=job-1') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(JobsView, { global: { plugins: [router] } })
  await settle(0)
  return { wrapper, router }
}
async function tick(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await Promise.resolve()
  await Promise.resolve()
}
function button(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((node) => node.text().trim() === text)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-30T23:04:03Z'))
  getJobMock.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
})

describe('WP7 作业轮询：权限/不可重试错误不开放刷新', () => {
  it('401 停止并提示重新登录；refreshNow 不再发请求', async () => {
    const fetchJob = vi.fn().mockRejectedValue(new HttpError(401, 'unauthorized'))
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().stopReason).toBe('unauthorized')
    expect(poller.snapshot().error).toContain('重新登录')
    poller.refreshNow()
    await tick(5000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
  })

  it('403 停止并提示联系管理员；refreshNow 不再发请求', async () => {
    const fetchJob = vi.fn().mockRejectedValue(new HttpError(403, 'forbidden'))
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().stopReason).toBe('forbidden')
    expect(poller.snapshot().error).toContain('联系管理员')
    poller.refreshNow()
    await tick(5000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
  })

  it('400/422 等不可重试 4xx 立即停止（不按网络失败重试 5 次），且不开放刷新', async () => {
    for (const status of [400, 409, 422]) {
      const fetchJob = vi.fn().mockRejectedValue(new HttpError(status, '请求被拒绝'))
      const poller = createJobPoller({ fetchJob })
      poller.start(queued)
      await tick(1000)
      expect(poller.snapshot().phase).toBe('stopped')
      expect(poller.snapshot().stopReason).toBe('rejected')
      await tick(60_000)
      expect(fetchJob).toHaveBeenCalledTimes(1)
      poller.refreshNow()
      await tick(60_000)
      expect(fetchJob).toHaveBeenCalledTimes(1)
    }
  })

  it('停止轮询只停止客户端刷新，不伪造服务端 cancelled；可手动继续', async () => {
    const fetchJob = vi.fn().mockResolvedValue(running)
    const snapshots: JobPollerSnapshot[] = []
    const poller = createJobPoller({ fetchJob, onUpdate: (snap) => snapshots.push(snap) })
    poller.start(queued)
    await tick(1000)
    poller.stopPolling()
    const snap = poller.snapshot()
    expect(snap.phase).toBe('manual')
    expect(snap.stopReason).toBe('user')
    expect(snap.job?.status).toBe('running')
    expect(snap.job?.status).not.toBe('cancelled')
    expect(snap.job?.cancel_requested_at ?? null).toBeNull()
    expect(snapshots.every((item) => item.job?.status !== 'cancelled')).toBe(true)
    await tick(30_000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    fetchJob.mockResolvedValueOnce(partial)
    poller.refreshNow()
    await tick(0)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().stopReason).toBe('terminal')
  })
})

describe('WP7 JobsView 权限与各状态下一步', () => {
  it('401 显示重新登录入口，立即刷新禁用且点击不发请求；不伪装为已取消', async () => {
    getJobMock.mockRejectedValue(new HttpError(401, '登录状态已失效'))
    const { wrapper, router } = await mountJobs()
    await settle(1000)
    expect(wrapper.text()).toContain('登录状态已失效')
    expect(wrapper.text()).toContain('重新登录')
    expect(wrapper.text()).not.toContain('已取消')
    const refresh = button(wrapper, '立即刷新')
    expect(refresh).toBeTruthy()
    expect(refresh!.attributes('disabled')).toBeDefined()
    await refresh!.trigger('click')
    await settle(5000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    const login = button(wrapper, '重新登录')
    expect(login).toBeTruthy()
    await login!.trigger('click')
    await settle(0)
    expect(router.currentRoute.value.path).toBe('/login')
    wrapper.unmount()
  })

  it('403 显示联系管理员，立即刷新禁用且不发请求', async () => {
    getJobMock.mockRejectedValue(new HttpError(403, '当前账号无权查看该作业'))
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.text()).toContain('当前账号无权限查看该作业')
    expect(wrapper.text()).toContain('联系管理员')
    const refresh = button(wrapper, '立即刷新')
    expect(refresh!.attributes('disabled')).toBeDefined()
    await refresh!.trigger('click')
    await settle(5000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('400/422 拒绝状态不开放刷新，并给出检查作业 ID/联系管理员下一步', async () => {
    getJobMock.mockRejectedValue(new HttpError(422, '请求参数校验失败'))
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.text()).toContain('请求参数校验失败')
    expect(wrapper.text()).toContain('联系管理员')
    const refresh = button(wrapper, '立即刷新')
    expect(refresh!.attributes('disabled')).toBeDefined()
    await refresh!.trigger('click')
    await settle(5000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('网络失败转手动后立即刷新仍可用；成功后恢复轮询', async () => {
    getJobMock.mockRejectedValue(new HttpError(0, '无法连接后端服务'))
    const { wrapper } = await mountJobs()
    await settle(60_000)
    expect(getJobMock).toHaveBeenCalledTimes(5)
    const refresh = button(wrapper, '立即刷新')
    expect(refresh!.attributes('disabled')).toBeUndefined()
    getJobMock.mockResolvedValueOnce(running)
    await refresh!.trigger('click')
    await settle(0)
    expect(wrapper.text()).toContain('运行中')
    wrapper.unmount()
  })

  it('页面隐藏暂停轮询给出下一步；回前台恢复', async () => {
    getJobMock.mockResolvedValue(running)
    const { wrapper } = await mountJobs()
    await settle(1000)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(0)
    expect(wrapper.text()).toContain('已暂停')
    expect(wrapper.text()).toContain('返回本页后会自动继续')
    await settle(5000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(0)
    expect(getJobMock).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  it('circuit_open / budget / partial / degraded 各自给出下一步', async () => {
    getJobMock.mockResolvedValueOnce(circuitJob)
    const circuit = await mountJobs()
    await settle(1000)
    expect(circuit.wrapper.text()).toContain('熔断冷却')
    expect(circuit.wrapper.text()).toContain('下一步')
    expect(circuit.wrapper.text()).toContain('联系管理员')
    circuit.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockResolvedValueOnce(budgetDeferred)
    const budget = await mountJobs()
    await settle(1000)
    expect(budget.wrapper.text()).toContain('已暂停')
    expect(budget.wrapper.text()).not.toContain('排队等待重试')
    expect(budget.wrapper.text()).toContain('预算')
    expect(budget.wrapper.text()).toContain('等待预算恢复')
    budget.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockResolvedValueOnce(partial)
    const part = await mountJobs()
    await settle(1000)
    expect(part.wrapper.text()).toContain('部分完成')
    expect(part.wrapper.text()).toContain('重新提交')
    part.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockResolvedValueOnce(degraded)
    const deg = await mountJobs()
    await settle(1000)
    expect(deg.wrapper.text()).toContain('已降级完成')
    expect(deg.wrapper.text()).toContain('重新运行')
    deg.wrapper.unmount()
  })
})

describe('WP7 审查修复：Jobs data-state 七态映射与 stop(user) 后手动刷新', () => {
  it('作业页 data-state 使用统一七态模型，业务子状态放 data-job-status', async () => {
    getJobMock.mockResolvedValueOnce(running)
    const loaded = await mountJobs()
    await settle(1000)
    expect(loaded.wrapper.find('.jobs__card').attributes('data-state')).toBe('loaded')
    expect(loaded.wrapper.find('.jobs__card').attributes('data-job-status')).toBe('running')
    loaded.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockResolvedValueOnce(partial)
    const part = await mountJobs()
    await settle(1000)
    expect(part.wrapper.find('.jobs__card').attributes('data-state')).toBe('partial')
    part.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockRejectedValue(new HttpError(400, '请求参数校验失败'))
    const rejected = await mountJobs()
    await settle(1000)
    expect(rejected.wrapper.find('.jobs__card').attributes('data-state')).toBe('error')
    expect(rejected.wrapper.find('.jobs__card').attributes('data-job-status')).toBe('rejected')
    rejected.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockRejectedValue(new HttpError(404, '作业不存在'))
    const missing = await mountJobs()
    await settle(1000)
    expect(missing.wrapper.find('.jobs__card').attributes('data-state')).toBe('empty')
    missing.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockRejectedValue(new HttpError(403, 'forbidden'))
    const forbidden = await mountJobs()
    await settle(1000)
    expect(forbidden.wrapper.find('.jobs__card').attributes('data-state')).toBe('forbidden')
    forbidden.wrapper.unmount()
  })

  it('已加载作业后下一轮轮询在途时 data-state 为 refreshing，保留旧作业状态', async () => {
    let resolveSecond: (job: Job) => void = () => {}
    getJobMock.mockResolvedValueOnce(running).mockImplementationOnce(
      () =>
        new Promise<Job>((resolve) => {
          resolveSecond = resolve
        }),
    )
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.find('.jobs__card').attributes('data-state')).toBe('loaded')
    await settle(1000)
    expect(wrapper.find('.jobs__card').attributes('data-state')).toBe('refreshing')
    expect(wrapper.find('.jobs__card-head').text()).toContain('运行中')
    resolveSecond(partial)
    await settle(0)
    expect(wrapper.find('.jobs__card').attributes('data-state')).toBe('partial')
    wrapper.unmount()
  })

  it('pause 阶段映射七态；stop(user) 后 refreshNow 可真正恢复请求', async () => {
    const fetchJob = vi.fn().mockResolvedValue(running)
    const poller = createJobPoller({ fetchJob })
    poller.start(queued)
    await tick(1000)
    expect(fetchJob).toHaveBeenCalledTimes(1)
    poller.stop('user')
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().stopReason).toBe('user')
    fetchJob.mockResolvedValueOnce(partial)
    poller.refreshNow()
    await tick(0)
    expect(fetchJob).toHaveBeenCalledTimes(2)
    expect(poller.snapshot().phase).toBe('stopped')
    expect(poller.snapshot().stopReason).toBe('terminal')
    expect(poller.snapshot().partial).toBe(true)
  })
})
