import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { HttpError } from '@/api/http'
import { normalizeJob, type Job } from '@/api/jobs'

const getJobMock = vi.fn()
vi.mock('@/api/jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/jobs')>()
  return {
    ...actual,
    getJob: (...args: unknown[]) => getJobMock(...args),
  }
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
const failed = fixtureJob('jobs-failed.json')
const budgetDeferred = fixtureJob('jobs-budget-deferred.json')
const cancelled = fixtureJob('jobs-cancelled.json')

const Blank = { template: '<div />' }

function makeRouter(): Router {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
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

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-30T23:04:03Z'))
  getJobMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
})

describe('JobsView 只读作业状态', () => {
  it('通过 ?id= 加载并按 1s 间隔轮询；202 的 queued 不显示为完成', async () => {
    getJobMock.mockResolvedValueOnce(queued).mockResolvedValue(running)
    const { wrapper } = await mountJobs()
    expect(wrapper.text()).toContain('作业 job-1')
    expect(getJobMock).not.toHaveBeenCalled()
    await settle(1000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    expect(getJobMock).toHaveBeenCalledWith(
      'job-1',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(wrapper.text()).toContain('排队中')
    expect(wrapper.text()).not.toContain('已完成')
    // 第一轮返回 queued，第二轮返回 running
    await settle(1500)
    expect(wrapper.text()).toContain('运行中')
    await settle(1000)
    expect(wrapper.text()).toContain('成功 2 / 运行 1 / 排队 2 / 重试 1 / 失败 0 / 跳过 0（共 6）')
    expect(wrapper.text()).toContain('模型尝试 4 次')
    expect(wrapper.text()).toContain('重试 1 次')
    expect(wrapper.text()).toContain('预算延迟 0 次')
    expect(wrapper.text()).toContain('最大尝试 3')
    expect(wrapper.text()).toContain('ar-1')
    wrapper.unmount()
  })

  it('partial 显示部分完成与成功/失败计数；degraded 显示功能受限，不伪装完全成功', async () => {
    getJobMock.mockResolvedValueOnce(partial)
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.text()).toContain('部分完成（成功 4 / 失败 1）')
    expect(wrapper.text()).toContain('部分目标成功，其他目标失败')
    expect(wrapper.text()).toContain('成功 4 / 失败 1')
    wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockResolvedValueOnce(degraded)
    const second = await mountJobs()
    await settle(1000)
    expect(second.wrapper.text()).toContain('已降级完成（功能受限）')
    expect(second.wrapper.text()).toContain('部分阶段使用了规则/本地降级产出')
    second.wrapper.unmount()
  })

  it('旧服务 queued + retry_after（无 recovery）也显示已暂停与预计时间，不显示失败', async () => {
    getJobMock.mockResolvedValue(budgetDeferred)
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.find('.jobs__card').attributes('data-view-state')).toBe('paused')
    expect(wrapper.text()).toContain('已暂停')
    expect(wrapper.text()).toContain('预计')
    expect(wrapper.text()).toContain('57 秒')
    expect(wrapper.text()).not.toContain('排队等待重试')
    expect(wrapper.text()).not.toContain('作业失败')
    wrapper.unmount()
  })

  it('failed 显示脱敏错误与 error_category；cancelled 显示已取消', async () => {
    getJobMock.mockResolvedValueOnce(failed)
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.text()).toContain('作业失败')
    expect(wrapper.text()).not.toContain('provider_timeout')
    expect(wrapper.text()).toContain('分析失败，请稍后重试')
    wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockResolvedValueOnce(cancelled)
    const second = await mountJobs()
    await settle(1000)
    expect(second.wrapper.text()).toContain('已取消')
    expect(second.wrapper.text()).toContain('cancelled')
    second.wrapper.unmount()
  })

  it('停止刷新只停止轮询并保留 jobId；立即刷新可继续查询', async () => {
    getJobMock.mockResolvedValueOnce(running).mockResolvedValueOnce(partial)
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.text()).toContain('运行中')
    const stopButton = wrapper.findAll('button').find((node) => node.text() === '停止刷新')
    expect(stopButton).toBeTruthy()
    await stopButton!.trigger('click')
    expect(wrapper.text()).toContain('已停止自动刷新，保留任务 ID')
    await settle(60_000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    const refreshButton = wrapper.findAll('button').find((node) => node.text() === '立即刷新')
    expect(refreshButton).toBeTruthy()
    await refreshButton!.trigger('click')
    await settle(0)
    expect(getJobMock).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('部分完成（成功 4 / 失败 1）')
    // 终态后立即刷新按钮禁用
    expect(refreshButton!.attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })

  it('404 作业过期停止轮询并提示；403 提示无权限；401 提示登录状态', async () => {
    getJobMock.mockRejectedValueOnce(new HttpError(404, '作业不存在或已过期'))
    const first = await mountJobs()
    await settle(1000)
    expect(first.wrapper.text()).toContain('作业不存在或已过期（已停止轮询）')
    expect(first.wrapper.text()).toContain('作业不存在或已过期')
    first.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockRejectedValue(new HttpError(403, '当前账号无权查看该作业'))
    const second = await mountJobs()
    await settle(1000)
    expect(second.wrapper.text()).toContain('当前账号无权限查看该作业（已停止轮询）')
    second.wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockRejectedValue(new HttpError(401, '登录状态已失效，请重新登录'))
    const third = await mountJobs()
    await settle(1000)
    expect(third.wrapper.text()).toContain('登录状态已失效')
    third.wrapper.unmount()
  })

  it('连续失败转为手动重试提示；「立即刷新」恢复后继续轮询', async () => {
    getJobMock.mockRejectedValue(new HttpError(0, '无法连接后端服务'))
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(wrapper.text()).toContain('无法连接后端服务')
    await settle(60_000)
    expect(getJobMock).toHaveBeenCalledTimes(5)
    expect(wrapper.text()).toContain('连接中断，已保留任务 ID')
    const callsBefore = getJobMock.mock.calls.length
    getJobMock.mockResolvedValueOnce(running)
    const refreshButton = wrapper.findAll('button').find((node) => node.text() === '立即刷新')
    await refreshButton!.trigger('click')
    await settle(0)
    expect(getJobMock.mock.calls.length).toBe(callsBefore + 1)
    expect(wrapper.text()).toContain('运行中')
    wrapper.unmount()
  })

  it('输入新作业 ID 提交后写入 URL 并开始轮询；空 ID 不提交', async () => {
    const { wrapper, router } = await mountJobs('/jobs')
    expect(wrapper.text()).toContain('请在上方输入作业 ID 查询状态')
    const form = wrapper.find('form')
    await form.trigger('submit')
    expect(router.currentRoute.value.query.id).toBeUndefined()
    await wrapper.find('#job-id-input').setValue(' job-9 ')
    getJobMock.mockResolvedValueOnce(queued)
    await form.trigger('submit')
    await settle(0)
    expect(router.currentRoute.value.query.id).toBe('job-9')
    expect(wrapper.text()).toContain('作业 job-9')
    await settle(1000)
    expect(getJobMock).toHaveBeenCalledWith('job-9', expect.anything())
    wrapper.unmount()
  })

  it('路由 query.id 变化时切换作业；卸载时取消在途请求并清理定时器', async () => {
    let resolvePending: (job: Job) => void = () => {}
    let capturedSignal: AbortSignal | undefined
    getJobMock.mockImplementationOnce(
      (_id: string, options?: { signal?: AbortSignal }) =>
        new Promise<Job>((resolve) => {
          capturedSignal = options?.signal
          resolvePending = resolve
        }),
    )
    const { wrapper, router } = await mountJobs('/jobs?id=job-1')
    await settle(1000)
    expect(wrapper.text()).toContain('正在刷新状态')
    expect(getJobMock).toHaveBeenCalledTimes(1)
    await router.replace('/jobs?id=job-2')
    await settle(0)
    expect(capturedSignal?.aborted).toBe(true)
    expect(wrapper.text()).toContain('作业 job-2')
    wrapper.unmount()
    resolvePending(running)
    await settle(10_000)
    // job-1 的迟到响应不覆盖；卸载后不再轮询
    expect(getJobMock).toHaveBeenCalledTimes(1)
  })

  it('隐藏标签页暂停轮询，回前台立即补拉，卸载移除 visibilitychange 监听', async () => {
    getJobMock.mockResolvedValue(running)
    const { wrapper } = await mountJobs()
    await settle(1000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(10_000)
    expect(getJobMock).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(0)
    expect(getJobMock).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    document.dispatchEvent(new Event('visibilitychange'))
    await settle(10_000)
    expect(getJobMock).toHaveBeenCalledTimes(2)
  })
})
