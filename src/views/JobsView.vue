<script setup lang="ts">
/**
 * 只读异步作业状态视图（最小实现）。
 *
 * 仅管理员可见（路由 meta.roles=['admin']；后端 /v1/jobs 也应由 operator 访问）。
 * 用法：/jobs?id=<job_id> 或页面内输入作业 ID。状态由 useJobPolling 统一驱动：
 * - queued/running/succeeded/partial/failed/cancelled
 * - progress 阶段进度、attempts 重试计数
 * - partial/degraded 额外提示，不伪装成完全成功
 * - 隐藏标签页暂停轮询、回前台立即补拉、卸载取消在途请求
 * - 连续失败停止自动轮询保留作业 ID、30 分钟转手动刷新
 * - 401/403/4xx 不可重试错误停止轮询且不开放必然失败的刷新；仅网络/可重试状态可刷新
 * - 停止轮询只停止客户端刷新，不伪造服务端 cancelled
 * 本页只读，不提交新作业；后端未实现取消接口前仅提供「停止刷新」。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  createIdempotencyKey,
  deriveJobViewState,
  formatClock,
  jobStatusLabel,
  resumeJob,
  retryUntilMs,
  submitJob,
  type Job,
} from '@/api/jobs'
import { HttpError } from '@/api/http'
import { useJobPolling, type JobStopReason } from '@/composables/useJobPolling'
import type { PageState } from '@/utils/pageState'
import { safeErrorText, userSafeMessage } from '@/utils/safeMessage'

const route = useRoute()
const router = useRouter()
const jobIdInput = ref('')
const { snapshot, start, refreshNow, stopPolling } = useJobPolling()

function describeError(error: unknown): string {
  if (error instanceof HttpError) return safeErrorText(error, '请求失败')
  return safeErrorText(error, '请求失败')
}

/** WP9 v2 冻结的客户端视图状态：不伪造 cancelled，paused/partial/degraded 由字段派生 */
const jobViewState = computed(() =>
  snapshot.value.job ? deriveJobViewState(snapshot.value.job) : 'unknown',
)
const jobRecovery = computed(() => snapshot.value.job?.recovery ?? null)
const jobPaused = computed(() => Boolean(snapshot.value.job && jobViewState.value === 'paused'))
const pauseReasonText = computed(() => {
  const recovery = jobRecovery.value
  if (recovery) {
    if (recovery.reason) return userSafeMessage(recovery.reason, '作业已暂停')
    switch (recovery.reason_code) {
      case 'budget_limit':
        return '已触及 LLM 预算限制，作业已暂停'
      case 'llm_circuit_open':
        return 'LLM 服务暂时不可用，作业已暂停'
      default:
        return '作业已暂停'
    }
  }
  // 旧服务无 recovery：从 error_category 派生用户安全原因，不直接展示内部枚举
  const job = snapshot.value.job
  if (!job) return ''
  const category = (job.error_category ?? '').toLowerCase()
  const message = (job.error ?? '').toLowerCase()
  if (category.includes('circuit') || message.includes('circuit') || message.includes('熔断')) {
    return '模型服务熔断冷却中，作业已暂停'
  }
  if (category.includes('budget') || (job.attempts?.budget_deferrals ?? 0) > 0) {
    return userSafeMessage(job.error, '预算受限，作业已暂停')
  }
  if (category.includes('kill_switch')) {
    return userSafeMessage(job.error, '服务切换中，作业已暂停')
  }
  return userSafeMessage(job.error, '作业已暂停')
})
const pauseNextActionText = computed(() => {
  const recovery = jobRecovery.value
  if (recovery) {
    switch (recovery.next_action) {
      case 'wait':
        return '等待冷却结束后系统自动恢复'
      case 'auto_resume':
        return '系统将自动恢复作业，无需手动操作'
      case 'manual_resume':
        return recovery.resume_available
          ? '请联系管理员手动恢复该作业（需要管理员权限）'
          : '当前不可自动恢复，请联系管理员'
      default:
        return recovery.resume_available ? '可由管理员手动恢复' : '请稍后刷新查看状态'
    }
  }
  if (circuitOpen.value) {
    return '等待冷却结束后自动重试；若长时间无进展，请联系管理员检查模型服务'
  }
  if (budgetDeferred.value) {
    return '等待预算恢复后会自动继续；如需提前恢复，请联系管理员调整预算'
  }
  return '请稍后刷新查看状态，或联系管理员'
})
const pauseDetailText = computed(() => {
  const recovery = jobRecovery.value
  if (!snapshot.value.job) return ''
  const parts: string[] = []
  if (pauseReasonText.value) parts.push(pauseReasonText.value)
  if (pauseNextActionText.value) parts.push(`下一步：${pauseNextActionText.value}`)
  const seconds = recovery?.retry_after_seconds ?? snapshot.value.job.retry_after_seconds
  const waitingAutomatically = recovery
    ? recovery.next_action === 'wait' || recovery.next_action === 'auto_resume'
    : true
  // 只有明确等待自动恢复且仍有剩余秒数时才显示预计时间；0/已过冷却不显示虚假倒计时
  if (waitingAutomatically && typeof seconds === 'number' && seconds > 0) {
    parts.push(`预计约 ${seconds} 秒后可继续`)
  }
  if (
    recovery &&
    typeof recovery.auto_resume_attempts === 'number' &&
    typeof recovery.auto_resume_max_attempts === 'number' &&
    recovery.auto_resume_max_attempts > 0
  ) {
    parts.push(
      `自动恢复已尝试 ${recovery.auto_resume_attempts}/${recovery.auto_resume_max_attempts} 次`,
    )
  }
  if (recovery?.auto_resume_exhausted) parts.push('自动恢复次数已用尽，请联系管理员')
  return parts.join('；')
})

const resuming = ref(false)
const resumeError = ref('')
const canResumeJob = computed(() =>
  Boolean(jobPaused.value && jobRecovery.value?.resume_available === true),
)
async function resumeJobAction(): Promise<void> {
  if (!snapshot.value.jobId || resuming.value) return
  resuming.value = true
  resumeError.value = ''
  try {
    const resumed = await resumeJob(snapshot.value.jobId)
    start(resumed)
  } catch (error) {
    resumeError.value = describeError(error)
  } finally {
    resuming.value = false
  }
}

// G10：管理员提交异步分析作业（最小表单）；同一次失败重试复用同一 Idempotency-Key
const submitLimitInput = ref('10')
const submitForce = ref(false)
const submitting = ref(false)
const submitError = ref('')
const submitNotice = ref('')
let submitIdempotencyKey = ''

watch([submitLimitInput, submitForce], () => {
  submitIdempotencyKey = ''
})

async function submitNewJob(): Promise<void> {
  if (submitting.value) return
  submitError.value = ''
  submitNotice.value = ''
  const limit = Number(submitLimitInput.value)
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
    submitError.value = '分析条数需为 1–1000 的整数'
    return
  }
  if (!submitIdempotencyKey) submitIdempotencyKey = createIdempotencyKey()
  submitting.value = true
  try {
    const job = await submitJob(
      { limit, force: submitForce.value },
      { idempotencyKey: submitIdempotencyKey },
    )
    submitIdempotencyKey = ''
    submitNotice.value = job.idempotent_replay
      ? `幂等重放：已复用作业 ${job.id}，未重复创建新作业。`
      : `已提交作业 ${job.id}（202 仅表示已接收，正在轮询状态）。`
    if (job.id) {
      jobIdInput.value = job.id
      if (parseJobId(route.query.id) !== job.id) {
        await router.replace({ query: { ...route.query, id: job.id } })
      } else {
        mountJob(job.id)
      }
    }
  } catch (error) {
    submitError.value = describeError(error)
  } finally {
    submitting.value = false
  }
}

const statusLabel = computed(() => {
  const job = snapshot.value.job
  return job ? jobStatusLabel(job) : snapshot.value.phase === 'idle' ? '等待输入作业 ID' : '加载中…'
})

const statusTagType = computed<'success' | 'warning' | 'danger' | 'info'>(() => {
  const job = snapshot.value.job
  if (!job) return 'info'
  const view = jobViewState.value
  if (view === 'partial' || view === 'degraded' || view === 'paused') return 'warning'
  if (view === 'failed') return 'danger'
  if (view === 'succeeded') return 'success'
  if (view === 'cancelled') return 'info'
  if (view === 'queued' && retryUntilMs(job) !== null) return 'warning'
  return 'info'
})

const progress = computed(() => snapshot.value.job?.progress ?? null)
const progressPercent = computed(() => progress.value?.percent ?? 0)
const progressCounts = computed(() => {
  const p = progress.value
  if (!p) return ''
  return `成功 ${p.succeeded} / 运行 ${p.running} / 排队 ${p.queued} / 重试 ${p.retryable} / 失败 ${p.failed} / 跳过 ${p.skipped}（共 ${p.total}）`
})
const queuedRetryHint = computed(() => {
  const job = snapshot.value.job
  if (!job || job.status !== 'queued') return ''
  const until = retryUntilMs(job)
  if (until === null) return ''
  return `预计 ${formatClock(until)} 后可继续`
})
const retryWaitSeconds = computed(() => {
  const job = snapshot.value.job
  if (!job) return null
  if (typeof job.retry_after_seconds === 'number') return job.retry_after_seconds
  const until = retryUntilMs(job)
  return until === null ? null : Math.max(0, Math.ceil((until - Date.now()) / 1000))
})
const attemptsText = computed(() => {
  const attempts = snapshot.value.job?.attempts
  if (!attempts) return ''
  const parts: string[] = []
  if (typeof attempts.provider_attempts === 'number') {
    parts.push(`模型尝试 ${attempts.provider_attempts} 次`)
  }
  if (typeof attempts.total_retries === 'number') parts.push(`重试 ${attempts.total_retries} 次`)
  if (typeof attempts.budget_deferrals === 'number') {
    parts.push(`预算延迟 ${attempts.budget_deferrals} 次`)
  }
  if (typeof attempts.max_attempts === 'number') parts.push(`最大尝试 ${attempts.max_attempts}`)
  return parts.join('，')
})
const manualHint = computed(() => {
  if (snapshot.value.phase !== 'manual') return ''
  if (snapshot.value.stopReason === 'timeout') {
    return '任务仍在后台运行，稍后回来看；可点击「立即刷新」继续查询。'
  }
  if (snapshot.value.stopReason === 'network') {
    return '连接中断，已保留任务 ID，可点击「立即刷新」手动重试。'
  }
  if (snapshot.value.stopReason === 'user') {
    return '已停止自动刷新，保留任务 ID；可点击「立即刷新」继续查询。'
  }
  return ''
})
const jobError = computed(() => {
  const raw = snapshot.value.job?.error
  return raw ? userSafeMessage(raw, '作业执行出现异常，请稍后重试或联系管理员') : ''
})
const safePollError = computed(() => {
  const raw = snapshot.value.error
  return raw ? userSafeMessage(raw, '状态刷新失败，请稍后重试') : ''
})
const jobErrorTitle = computed(() => {
  const job = snapshot.value.job
  if (!job) return ''
  if (job.status === 'failed') return '作业失败'
  if (job.status === 'queued') return '排队说明'
  return '作业错误说明'
})
const queuedRetryDescription = computed(() => {
  const parts: string[] = []
  if (queuedRetryHint.value) {
    parts.push(
      retryWaitSeconds.value !== null
        ? `${queuedRetryHint.value}（约 ${retryWaitSeconds.value} 秒）`
        : queuedRetryHint.value,
    )
  }
  if (jobError.value) parts.push(jobError.value)
  return parts.join('；')
})

const isUnauthorized = computed(
  () => snapshot.value.phase === 'stopped' && snapshot.value.stopReason === 'unauthorized',
)
const isForbidden = computed(
  () => snapshot.value.phase === 'stopped' && snapshot.value.stopReason === 'forbidden',
)
const isRejected = computed(
  () => snapshot.value.phase === 'stopped' && snapshot.value.stopReason === 'rejected',
)
const isPaused = computed(() => snapshot.value.phase === 'paused')
const canStop = computed(() => snapshot.value.phase === 'polling')
const BLOCKED_REFRESH_REASONS: JobStopReason[] = [
  'terminal',
  'not-found',
  'unauthorized',
  'forbidden',
  'rejected',
  'disposed',
]
const canRefresh = computed(() => {
  if (!snapshot.value.jobId) return false
  if (snapshot.value.phase === 'stopped') {
    return !BLOCKED_REFRESH_REASONS.includes(snapshot.value.stopReason)
  }
  return true
})

const circuitOpen = computed(() => {
  const job = snapshot.value.job
  if (!job) return false
  const category = (job.error_category ?? '').toLowerCase()
  const message = (job.error ?? '').toLowerCase()
  return category.includes('circuit') || message.includes('circuit') || message.includes('熔断')
})
const budgetDeferred = computed(() => {
  const job = snapshot.value.job
  if (!job) return false
  const category = (job.error_category ?? '').toLowerCase()
  return category.includes('budget') || (job.attempts?.budget_deferrals ?? 0) > 0
})

const nextStepText = computed(() => {
  const snap = snapshot.value
  const job = snap.job
  if (snap.phase === 'paused') {
    return '页面处于后台，已暂停自动刷新；返回本页后会自动继续，也可点击「立即刷新」手动查询。'
  }
  if (isUnauthorized.value) {
    return '登录状态已失效，已停止轮询；请重新登录后再次查看作业状态。'
  }
  if (isForbidden.value) {
    return '当前账号无权查看该作业；请联系管理员确认作业访问权限。'
  }
  if (isRejected.value) {
    return '请求被拒绝且不会自动重试；请检查作业 ID 是否正确，如仍失败请联系管理员。'
  }
  if (!job) return ''
  if (jobPaused.value) {
    const detail = pauseDetailText.value
    return detail || '作业已暂停，请稍后刷新或联系管理员。'
  }
  if (job.status === 'queued' && circuitOpen.value) {
    return '模型服务熔断冷却中：系统会在冷却结束后自动重试；若长时间无进展，请联系管理员检查模型服务。'
  }
  if (job.status === 'queued' && budgetDeferred.value) {
    return '预算延迟：等待预算恢复后会自动继续；如需提前恢复，请联系管理员调整预算。'
  }
  if (snap.partial) {
    return '部分完成：请查看失败阶段的错误信息，确认后可重新提交作业；如为权限或配置问题请联系管理员。'
  }
  if (snap.degraded) {
    return '已降级完成：部分阶段使用规则/本地降级产出或待补算，可稍后重新运行以补齐结果；持续降级请联系管理员。'
  }
  if (job.status === 'failed') {
    return '作业失败：请根据错误分类修复配置或数据问题后重新提交；如为上游服务异常可稍后重试。'
  }
  if (job.status === 'cancelled') {
    return '作业已取消：服务端不会继续执行，如需继续请重新提交作业。'
  }
  return ''
})

/** 业务/生命周期子状态（data-job-status，供排障与测试细粒度断言） */
const jobBusinessState = computed(() => {
  const snap = snapshot.value
  if (!snap.jobId) return 'empty'
  if (snap.phase === 'paused') return 'paused'
  if (snap.stopReason === 'unauthorized') return 'unauthorized'
  if (snap.stopReason === 'forbidden') return 'forbidden'
  if (snap.stopReason === 'rejected') return 'rejected'
  if (snap.stopReason === 'not-found') return 'not-found'
  if (snap.partial) return 'partial'
  if (snap.degraded) return 'degraded'
  if (snap.job) return snap.job.status
  if (snap.error) return 'error'
  if (snap.phase === 'manual') return 'manual'
  return snap.phase
})

/** 统一七态页面模型（data-state）：业务状态映射到 initialLoading/refreshing/loaded/empty/partial/error/forbidden */
const jobPageState = computed<PageState>(() => {
  const snap = snapshot.value
  if (!snap.jobId) return 'empty'
  if (snap.stopReason === 'unauthorized' || snap.stopReason === 'forbidden') {
    return 'forbidden'
  }
  if (snap.stopReason === 'rejected') return 'error'
  if (snap.stopReason === 'not-found') return 'empty'
  if (snap.phase === 'polling' || snap.phase === 'paused') {
    if (snap.inFlight) return snap.job ? 'refreshing' : 'initialLoading'
    if (!snap.job) return snap.error ? 'error' : 'initialLoading'
    return snap.partial || snap.degraded ? 'partial' : 'loaded'
  }
  if (snap.phase === 'manual') {
    if (!snap.job) return 'error'
    return snap.stopReason === 'network' ? 'partial' : 'loaded'
  }
  if (snap.phase === 'stopped') {
    if (snap.partial || snap.degraded) return 'partial'
    if (snap.job?.status === 'failed') return 'error'
    if (snap.job?.status === 'cancelled') return 'empty'
    if (snap.job) return 'loaded'
    return 'error'
  }
  return 'empty'
})

function parseJobId(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0].trim()
  return ''
}

function mountJob(id: string): void {
  if (!id) return
  jobIdInput.value = id
  if (snapshot.value.jobId !== id || snapshot.value.phase === 'stopped') start(id)
}

function openJob(): void {
  const id = jobIdInput.value.trim()
  if (!id) return
  if (parseJobId(route.query.id) !== id) {
    void router.replace({ query: { ...route.query, id } })
    return
  }
  mountJob(id)
}

function goLogin(): void {
  void router.push({ path: '/login', query: { redirect: route.fullPath } }).catch(() => undefined)
}

watch(
  () => route.query.id,
  (value) => mountJob(parseJobId(value)),
  { immediate: true },
)

onMounted(() => {
  const id = parseJobId(route.query.id)
  if (id) mountJob(id)
})

function jobSummary(job: Job): string {
  return `${job.id} · ${jobStatusLabel(job)}`
}
</script>

<template>
  <section class="jobs">
    <header class="jobs__head">
      <h1 class="jobs__title">异步作业状态</h1>
      <p class="jobs__desc">
        提交异步任务后，这里按作业 ID 轮询状态；HTTP 202 只代表已接收，不代表任务完成。
      </p>
    </header>

    <form class="jobs__form" role="search" @submit.prevent="openJob">
      <label class="visually-hidden" for="job-id-input">作业 ID</label>
      <el-input
        id="job-id-input"
        v-model="jobIdInput"
        class="jobs__input"
        placeholder="输入作业 ID"
        maxlength="128"
      />
      <el-button type="primary" native-type="submit">查看状态</el-button>
    </form>

    <form class="jobs__form jobs__submit" aria-label="提交分析作业" @submit.prevent="submitNewJob">
      <label class="visually-hidden" for="job-submit-limit">分析条数</label>
      <el-input
        id="job-submit-limit"
        v-model="submitLimitInput"
        class="jobs__input jobs__input--limit"
        type="number"
        min="1"
        max="1000"
        placeholder="分析条数（1–1000）"
      />
      <el-checkbox v-model="submitForce">强制重新分析</el-checkbox>
      <el-button
        type="primary"
        native-type="button"
        :loading="submitting"
        :disabled="submitting"
        @click="submitNewJob"
      >
        提交分析作业
      </el-button>
    </form>

    <el-alert
      v-if="submitError"
      type="error"
      show-icon
      :closable="false"
      title="作业提交失败"
      :description="submitError"
    />
    <p v-if="submitNotice" class="jobs__note" role="status" aria-live="polite">
      {{ submitNotice }}
    </p>

    <div v-if="!snapshot.jobId" class="jobs__empty">
      <p>请在上方输入作业 ID 查询状态。</p>
    </div>

    <el-card
      v-else
      class="jobs__card"
      shadow="never"
      :aria-label="jobSummary"
      :data-state="jobPageState"
      :data-job-status="jobBusinessState"
      :data-view-state="jobViewState"
    >
      <template #header>
        <div class="jobs__card-head">
          <span class="jobs__id">作业 {{ snapshot.jobId }}</span>
          <el-tag :type="statusTagType" effect="light">{{ statusLabel }}</el-tag>
          <el-tag v-if="snapshot.job?.idempotent_replay" type="info" effect="plain">
            幂等重放
          </el-tag>
        </div>
      </template>

      <template v-if="snapshot.job">
        <div v-if="progress" class="jobs__progress">
          <el-progress :percentage="progressPercent" :stroke-width="10" aria-label="作业进度" />
          <p class="jobs__counts">{{ progressCounts }}</p>
        </div>

        <el-alert
          v-if="snapshot.partial"
          type="warning"
          show-icon
          :closable="false"
          title="部分完成"
          :description="
            progress
              ? `部分目标成功，其他目标失败（成功 ${progress.succeeded} / 失败 ${progress.failed}），请查看错误详情。`
              : '部分目标成功，其他目标失败，请查看错误详情。'
          "
        />
        <el-alert
          v-if="snapshot.degraded"
          type="warning"
          show-icon
          :closable="false"
          title="已降级完成（功能受限）"
          description="部分阶段使用了规则/本地降级产出或待补算，不等同于完整成功。"
        />
        <el-alert
          v-if="jobPaused"
          type="warning"
          show-icon
          :closable="false"
          title="作业已暂停"
          :description="pauseDetailText"
        />
        <el-alert
          v-if="!jobPaused && (queuedRetryHint || (snapshot.job.status === 'queued' && jobError))"
          type="info"
          show-icon
          :closable="false"
          title="排队等待重试"
          :description="queuedRetryDescription"
        />
        <el-alert
          v-if="manualHint"
          :type="snapshot.stopReason === 'network' ? 'error' : 'info'"
          show-icon
          :closable="false"
          title="自动刷新已暂停"
          :description="manualHint"
        />
        <el-alert
          v-if="snapshot.error && !manualHint"
          type="error"
          show-icon
          :closable="false"
          title="状态刷新失败"
          :description="safePollError"
        />
        <el-alert
          v-if="jobError && snapshot.job.status !== 'queued'"
          :type="snapshot.job.status === 'failed' ? 'error' : 'warning'"
          show-icon
          :closable="false"
          :title="jobErrorTitle"
          :description="jobError"
        />
        <el-alert
          v-if="resumeError"
          type="error"
          show-icon
          :closable="false"
          title="恢复作业失败"
          :description="resumeError"
        />

        <dl class="jobs__meta">
          <template v-if="attemptsText">
            <dt>重试情况</dt>
            <dd>{{ attemptsText }}</dd>
          </template>
          <template v-if="snapshot.job.analysis_run_id">
            <dt>分析运行</dt>
            <dd>{{ snapshot.job.analysis_run_id }}</dd>
          </template>
          <template v-if="snapshot.job.created_at">
            <dt>创建时间</dt>
            <dd>{{ snapshot.job.created_at }}</dd>
          </template>
          <template v-if="snapshot.job.started_at">
            <dt>开始时间</dt>
            <dd>{{ snapshot.job.started_at }}</dd>
          </template>
          <template v-if="snapshot.job.finished_at">
            <dt>结束时间</dt>
            <dd>{{ snapshot.job.finished_at }}</dd>
          </template>
          <template v-if="snapshot.job.terminal_reason">
            <dt>终止原因</dt>
            <dd>{{ snapshot.job.terminal_reason }}</dd>
          </template>
        </dl>

        <p v-if="snapshot.inFlight" class="jobs__note" role="status" aria-live="polite">
          正在刷新状态…
        </p>
        <p v-else-if="isPaused" class="jobs__note" role="status" aria-live="polite">
          已暂停自动刷新（页面在后台）。
        </p>
        <p v-else-if="snapshot.stopReason === 'not-found'" class="jobs__note" role="status">
          作业不存在或已过期（已停止轮询）。
        </p>
        <p v-else-if="isUnauthorized" class="jobs__note" role="status">
          登录状态已失效，已停止轮询，请重新登录后重试。
        </p>
        <p v-else-if="isForbidden" class="jobs__note" role="status">
          当前账号无权限查看该作业（已停止轮询）。
        </p>
        <p v-else-if="isRejected" class="jobs__note" role="status">
          作业状态请求被拒绝（已停止轮询）。
        </p>
        <p v-else-if="snapshot.stopReason === 'terminal'" class="jobs__note" role="status">
          作业已结束，停止轮询。
        </p>
      </template>
      <template v-else>
        <p v-if="snapshot.stopReason === 'not-found'" class="jobs__note" role="status">
          作业不存在或已过期（已停止轮询）。
        </p>
        <p v-else-if="snapshot.stopReason === 'forbidden'" class="jobs__note" role="status">
          当前账号无权限查看该作业（已停止轮询）。
        </p>
        <p v-else-if="snapshot.stopReason === 'unauthorized'" class="jobs__note" role="status">
          登录状态已失效，已停止轮询，请重新登录后重试。
        </p>
        <p v-else-if="isRejected" class="jobs__note" role="status">
          作业状态请求被拒绝（已停止轮询）。
        </p>
        <p v-else-if="isPaused" class="jobs__note" role="status" aria-live="polite">
          已暂停自动刷新（页面在后台）。
        </p>
        <p v-if="manualHint" class="jobs__note" role="status" aria-live="polite">
          {{ manualHint }}
        </p>
        <el-alert
          v-if="
            snapshot.error &&
            snapshot.stopReason !== 'not-found' &&
            snapshot.stopReason !== 'forbidden' &&
            snapshot.stopReason !== 'unauthorized'
          "
          type="error"
          show-icon
          :closable="false"
          title="状态刷新失败"
          :description="safePollError"
        />
        <p v-if="snapshot.inFlight" class="jobs__note" role="status">正在刷新状态…</p>
        <p v-else-if="!snapshot.error && !snapshot.stopReason" class="jobs__note" role="status">
          正在读取作业状态…
        </p>
      </template>

      <p v-if="nextStepText" class="jobs__next" role="status" aria-live="polite">
        <strong>下一步：</strong>{{ nextStepText }}
      </p>

      <div class="jobs__actions">
        <el-button v-if="isUnauthorized" type="primary" @click="goLogin">重新登录</el-button>
        <el-button
          v-if="canResumeJob"
          type="warning"
          :loading="resuming"
          :disabled="resuming"
          @click="resumeJobAction"
        >
          恢复作业
        </el-button>
        <el-button :disabled="!canRefresh" @click="refreshNow">立即刷新</el-button>
        <el-button v-if="canStop" @click="stopPolling">停止刷新</el-button>
      </div>
    </el-card>
  </section>
</template>

<style scoped>
.jobs {
  max-width: var(--layout-max-width);
  margin: 0 auto;
  display: grid;
  gap: var(--space-4);
}

.jobs__title {
  margin: 0;
}

.jobs__desc {
  margin: var(--space-1) 0 0;
  color: var(--color-text-muted);
}

.jobs__form {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.jobs__input {
  max-width: 420px;
}

.jobs__input--limit {
  max-width: 180px;
}

.jobs__card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.jobs__id {
  font-family: var(--font-family-mono, monospace);
  word-break: break-all;
}

.jobs__progress {
  margin-bottom: var(--space-3);
}

.jobs__counts {
  margin: var(--space-1) 0 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.jobs__meta {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: var(--space-1) var(--space-3);
  margin: var(--space-3) 0;
}

.jobs__meta dt {
  color: var(--color-text-muted);
}

.jobs__meta dd {
  margin: 0;
  word-break: break-all;
}

.jobs__note {
  margin: var(--space-2) 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.jobs__next {
  margin: var(--space-2) 0;
  padding: var(--space-2) var(--space-3);
  border-left: 3px solid var(--color-primary);
  border-radius: var(--radius-base);
  background: var(--color-primary-bg);
  color: var(--color-text);
  font-size: var(--font-size-sm);
}

.jobs__actions {
  display: flex;
  gap: var(--space-2);
  margin-top: var(--space-3);
}

.jobs__empty {
  color: var(--color-text-muted);
}

@media (max-width: 768px) {
  .jobs__form :deep(.el-input),
  .jobs__form :deep(.el-button) {
    max-width: none;
  }

  .jobs__card-head {
    flex-wrap: wrap;
    justify-content: flex-start;
  }

  .jobs__id {
    flex: 1 1 100%;
    min-width: 0;
  }

  .jobs__actions {
    flex-wrap: wrap;
  }

  .jobs__meta {
    grid-template-columns: minmax(0, max-content) minmax(0, 1fr);
  }
}

@media (max-width: 480px) {
  .jobs__form {
    align-items: stretch;
  }

  .jobs__form :deep(.el-input),
  .jobs__form :deep(.el-button) {
    width: 100%;
  }

  .jobs__actions {
    flex-direction: column;
  }

  .jobs__actions :deep(.el-button) {
    width: 100%;
    margin-left: 0;
  }

  .jobs__meta {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-1);
  }
}
</style>
