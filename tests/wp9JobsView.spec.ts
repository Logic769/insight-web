/** WP9 v2 JobsView 契约测试：view_state 派生、recovery 文案/动作、手动恢复与作业提交幂等重放标记。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, type Router } from 'vue-router'
import { HttpError } from '@/api/http'
import { normalizeJob, type Job } from '@/api/jobs'

const getJobMock = vi.fn()
const submitJobMock = vi.fn()
const resumeJobMock = vi.fn()
vi.mock('@/api/jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/jobs')>()
  return {
    ...actual,
    getJob: (...args: unknown[]) => getJobMock(...args),
    submitJob: (...args: unknown[]) => submitJobMock(...args),
    resumeJob: (...args: unknown[]) => resumeJobMock(...args),
  }
})

import JobsView from '@/views/JobsView.vue'

const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'contract-v2')
function fixtureJob(name: string): Job {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as { data: unknown }
  return normalizeJob(raw.data)
}
const queued = fixtureJob('jobs-queued.json')
const running = fixtureJob('jobs-running-progress.json')
const succeeded = fixtureJob('jobs-succeeded.json')
const partial = fixtureJob('jobs-succeeded-partial.json')
const degraded = fixtureJob('jobs-succeeded-degraded.json')
const pausedBudget = fixtureJob('jobs-paused-budget.json')
const pausedCircuit = fixtureJob('jobs-paused-circuit.json')
const failed = fixtureJob('jobs-failed.json')
const cancelled = fixtureJob('jobs-cancelled.json')
const accepted = fixtureJob('jobs-submit-accepted.json')
const replay = fixtureJob('jobs-submit-replay.json')
function fixtureRaw(name: string): Record<string, unknown> {
  const raw = JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as {
    data: Record<string, unknown>
  }
  return raw.data
}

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
async function mountJobs(path = '/jobs?id=job-demo-0001') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(JobsView, { global: { plugins: [router] } })
  await settle(0)
  return { wrapper, router }
}
function button(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((node) => node.text().trim() === text)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T08:00:00Z'))
  getJobMock.mockReset()
  submitJobMock.mockReset()
  resumeJobMock.mockReset()
})
afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
})

describe('WP9 JobsView v2 view_state 与 recovery', () => {
  it('paused-budget：view_state=paused，展示暂停原因/下一步/预计时间与恢复入口，legacy status 仍为 queued', async () => {
    getJobMock.mockResolvedValue(pausedBudget)
    const { wrapper } = await mountJobs()
    await settle(1000)
    const card = wrapper.find('.jobs__card')
    expect(card.attributes('data-view-state')).toBe('paused')
    expect(card.attributes('data-job-status')).toBe('queued')
    expect(wrapper.text()).toContain('已暂停')
    expect(wrapper.text()).toContain('已触及 LLM 预算限制，作业已暂停')
    expect(wrapper.text()).toContain('等待冷却结束后系统自动恢复')
    expect(wrapper.text()).toContain('预计约 57 秒后可继续')
    expect(wrapper.text()).toContain('自动恢复已尝试 0/3 次')
    expect(wrapper.text()).not.toContain('已取消')
    expect(button(wrapper, '恢复作业')).toBeTruthy()
    wrapper.unmount()
  })

  it('paused-circuit：cooldown 已过不显示虚假倒计时，提示联系管理员手动恢复并提供恢复按钮', async () => {
    getJobMock.mockResolvedValue(pausedCircuit)
    const { wrapper } = await mountJobs()
    await settle(1000)
    const card = wrapper.find('.jobs__card')
    expect(card.attributes('data-view-state')).toBe('paused')
    expect(wrapper.text()).toContain('LLM 服务暂时不可用，作业已暂停')
    expect(wrapper.text()).toContain('请联系管理员手动恢复')
    expect(wrapper.text()).toContain('自动恢复已尝试 1/3 次')
    expect(wrapper.text()).not.toContain('预计约')
    expect(wrapper.text()).not.toContain('秒后可继续')
    expect(button(wrapper, '恢复作业')).toBeTruthy()
    wrapper.unmount()
  })

  it('queued/running/succeeded/partial/degraded/failed/cancelled 的 view_state 与文案不伪造', async () => {
    const cases: Array<[string, Job, string, string]> = [
      ['queued', queued, 'queued', '排队中'],
      ['running', running, 'running', '运行中'],
      ['succeeded', succeeded, 'succeeded', '已完成'],
      ['partial', partial, 'partial', '部分完成'],
      ['degraded', degraded, 'degraded', '已降级完成'],
      ['failed', failed, 'failed', '失败'],
      ['cancelled', cancelled, 'cancelled', '已取消'],
    ]
    for (const [name, job, viewState, label] of cases) {
      getJobMock.mockReset()
      getJobMock.mockResolvedValue(job)
      const { wrapper } = await mountJobs()
      await settle(1000)
      expect(wrapper.find('.jobs__card').attributes('data-view-state'), name).toBe(viewState)
      expect(wrapper.text(), name).toContain(label)
      if (name === 'partial' || name === 'degraded') {
        expect(wrapper.find('.jobs__card').attributes('data-state')).toBe('partial')
      }
      wrapper.unmount()
    }
  })

  it('恢复作业：调用 resumeJob 并切到返回的 running 状态；403 时展示无权限文案', async () => {
    getJobMock.mockResolvedValue(pausedCircuit)
    resumeJobMock.mockResolvedValueOnce(running)
    const { wrapper } = await mountJobs()
    await settle(1000)
    await button(wrapper, '恢复作业')!.trigger('click')
    await settle(0)
    expect(resumeJobMock).toHaveBeenCalledWith('job-demo-0001')
    expect(wrapper.find('.jobs__card').attributes('data-view-state')).toBe('running')
    wrapper.unmount()

    getJobMock.mockReset()
    getJobMock.mockResolvedValue(pausedCircuit)
    resumeJobMock.mockReset()
    resumeJobMock.mockRejectedValueOnce(new HttpError(403, '当前账号无权恢复该作业'))
    const second = await mountJobs()
    await settle(1000)
    await button(second.wrapper, '恢复作业')!.trigger('click')
    await settle(0)
    expect(second.wrapper.text()).toContain('恢复作业失败')
    expect(second.wrapper.text()).toContain('当前账号无权恢复该作业')
    second.wrapper.unmount()
  })

  it('旧服务无 recovery 的 paused 文案与 data-view-state 一致，且不伪造恢复入口', async () => {
    const legacyBudget = normalizeJob({
      ...fixtureRaw('jobs-paused-budget.json'),
      recovery: undefined,
    })
    getJobMock.mockResolvedValue(legacyBudget)
    const { wrapper } = await mountJobs()
    await settle(1000)
    const card = wrapper.find('.jobs__card')
    expect(card.attributes('data-view-state')).toBe('paused')
    expect(card.attributes('data-job-status')).toBe('queued')
    expect(wrapper.text()).toContain('已暂停')
    expect(wrapper.text()).toContain('LLM 预算已达硬上限，已阻止新请求')
    expect(wrapper.text()).toContain('等待预算恢复')
    expect(wrapper.text()).toContain('预计约 57 秒后可继续')
    expect(wrapper.text()).not.toContain('排队等待重试')
    expect(button(wrapper, '恢复作业')).toBeUndefined()
    wrapper.unmount()

    const legacyCircuit = normalizeJob({
      ...fixtureRaw('jobs-paused-circuit.json'),
      recovery: undefined,
    })
    getJobMock.mockReset()
    getJobMock.mockResolvedValue(legacyCircuit)
    const second = await mountJobs()
    await settle(1000)
    expect(second.wrapper.find('.jobs__card').attributes('data-view-state')).toBe('paused')
    expect(second.wrapper.text()).toContain('已暂停')
    expect(second.wrapper.text()).toContain('熔断冷却')
    expect(second.wrapper.text()).toContain('联系管理员')
    expect(second.wrapper.text()).not.toContain('排队等待重试')
    expect(button(second.wrapper, '恢复作业')).toBeUndefined()
    second.wrapper.unmount()
  })

  it('Jobs 错误文案经 user-safe 过滤：不展示 error_category / provider / SQL / traceback / 内部 URL', async () => {
    const unsafe = normalizeJob({
      ...fixtureRaw('jobs-failed.json'),
      error: 'Traceback: provider SQL http://internal.local/v1/jobs?token=secret api_key=abc',
      error_category: 'provider_timeout',
    })
    getJobMock.mockResolvedValue(unsafe)
    const { wrapper } = await mountJobs()
    await settle(1000)
    const text = wrapper.text()
    expect(text).toContain('作业失败')
    expect(text).toContain('作业执行出现异常，请稍后重试或联系管理员')
    expect(text).not.toContain('provider_timeout')
    expect(text).not.toContain('Traceback')
    expect(text).not.toContain('SQL')
    expect(text).not.toContain('internal.local')
    expect(text).not.toContain('token=secret')
    expect(text).not.toContain('api_key')
    wrapper.unmount()
  })
})

describe('WP9 JobsView G10 作业提交与幂等重放标记', () => {
  it('提交接受 202：显示已接收并跳转作业 ID；重复点击只发一次请求', async () => {
    let resolveSubmit: (job: Job) => void = () => {}
    submitJobMock.mockImplementationOnce(
      () =>
        new Promise<Job>((resolve) => {
          resolveSubmit = resolve
        }),
    )
    getJobMock.mockResolvedValue(queued)
    const { wrapper, router } = await mountJobs('/jobs')
    await wrapper.find('#job-submit-limit').setValue('5')
    const submitButton = button(wrapper, '提交分析作业')!
    await submitButton.trigger('click')
    await submitButton.trigger('click')
    await settle(0)
    expect(submitJobMock).toHaveBeenCalledTimes(1)
    const [payload, options] = submitJobMock.mock.calls[0] as [
      { limit: number; force: boolean },
      { idempotencyKey?: string },
    ]
    expect(payload).toEqual({ limit: 5, force: false })
    expect(options.idempotencyKey).toBeTruthy()
    resolveSubmit(accepted)
    await settle(0)
    await settle(0)
    expect(router.currentRoute.value.query.id).toBe('job-demo-0002')
    expect(wrapper.text()).toContain('已提交作业 job-demo-0002')
    expect(wrapper.text()).toContain('202 仅表示已接收')
    wrapper.unmount()
  })

  it('幂等重放响应：提示复用作业并显示“幂等重放”标记，不当作新作业', async () => {
    submitJobMock.mockResolvedValueOnce(replay)
    getJobMock.mockResolvedValue(replay)
    const { wrapper, router } = await mountJobs('/jobs')
    await wrapper.find('#job-submit-limit').setValue('10')
    await button(wrapper, '提交分析作业')!.trigger('click')
    await settle(0)
    await settle(0)
    expect(router.currentRoute.value.query.id).toBe('job-demo-0002')
    expect(wrapper.text()).toContain('幂等重放：已复用作业 job-demo-0002')
    expect(wrapper.text()).toContain('未重复创建新作业')
    await settle(1000)
    expect(wrapper.text()).toContain('幂等重放')
    wrapper.unmount()
  })

  it('提交失败后重试复用同一 Idempotency-Key；修改表单后生成新 key', async () => {
    submitJobMock
      .mockRejectedValueOnce(new HttpError(503, '待处理作业过多，请稍后再试', { retryable: true }))
      .mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce(accepted)
    getJobMock.mockResolvedValue(queued)
    const { wrapper } = await mountJobs('/jobs')
    await wrapper.find('#job-submit-limit').setValue('5')
    await button(wrapper, '提交分析作业')!.trigger('click')
    await settle(0)
    expect(wrapper.text()).toContain('作业提交失败')
    expect(wrapper.text()).toContain('待处理作业过多，请稍后再试')
    await button(wrapper, '提交分析作业')!.trigger('click')
    await settle(0)
    await settle(0)
    const firstKey = (submitJobMock.mock.calls[0] as [unknown, { idempotencyKey?: string }])[1]
      .idempotencyKey
    const secondKey = (submitJobMock.mock.calls[1] as [unknown, { idempotencyKey?: string }])[1]
      .idempotencyKey
    expect(firstKey).toBeTruthy()
    expect(secondKey).toBe(firstKey)
    // 修改表单代表新的用户动作：生成新 key
    await wrapper.find('#job-submit-limit').setValue('6')
    await button(wrapper, '提交分析作业')!.trigger('click')
    await settle(0)
    const thirdKey = (submitJobMock.mock.calls[2] as [unknown, { idempotencyKey?: string }])[1]
      .idempotencyKey
    expect(thirdKey).toBeTruthy()
    expect(thirdKey).not.toBe(firstKey)
    wrapper.unmount()
  })
})
