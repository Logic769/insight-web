<script setup lang="ts">
/**
 * 登录页（Element Plus 版）。
 * 规范 2.2.1（二）模块一：账号密码表单、必填与密码长度校验、回车提交、
 * 连续 5 次失败锁定 15 分钟、密码显示/隐藏切换、登录框居中渐变背景。
 *
 * 普通登录与管理员登录复用本组件：/login 面向普通用户，/admin-login 为管理员入口，
 * 管理员需从登录页点击「管理员登录」进入后输入管理员账号和密码。
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { FormInstance, FormRules } from 'element-plus'
import { ArrowLeft, ArrowRight, Lock, Setting, User } from '@element-plus/icons-vue'
import { useAuthStore, LOCK_DURATION_MS, MAX_LOGIN_ATTEMPTS } from '@/stores/auth'
import { safeErrorText, safeTraceId } from '@/utils/safeMessage'

const router = useRouter()
const route = useRoute()
const auth = useAuthStore()

/** 是否为「管理员登录」入口（/admin-login），复用同一套表单 */
const isAdminEntry = computed(() => route.name === 'admin-login')

const formRef = ref<FormInstance>()
const form = reactive({ username: '', password: '' })
const submitting = ref(false)
const formError = ref('')
const formErrorTrace = ref('')
/** 请求序号：切换入口后作废在途登录请求的迟到响应 */
let requestSeq = 0

const pageTitle = computed(() => (isAdminEntry.value ? '管理员登录' : '政策情报与项目申报智能助手'))
const pageSubtitle = computed(() =>
  isAdminEntry.value ? '请使用管理员账号和密码登录' : '请登录后进入系统',
)
const pageHint = computed(() =>
  isAdminEntry.value
    ? '仅限管理员账号登录，普通账号无法进入管理控制台'
    : '请使用管理员分配的账号登录',
)
const submitText = computed(() => {
  if (submitting.value) return '登录中…'
  return isAdminEntry.value ? '登录管理控制台' : '登 录'
})

/** 普通/管理员入口互跳，保留原 redirect 以便登录后回到目标页 */
const switchTarget = computed(() => ({
  name: isAdminEntry.value ? 'login' : 'admin-login',
  query: route.query.redirect ? { redirect: route.query.redirect } : undefined,
}))

/** 锁定倒计时：每秒刷新一次，锁过期后自动消失 */
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null

function startTimer(): void {
  if (timer !== null) return
  timer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
}

function stopTimer(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

const lockRemaining = computed(() => {
  void now.value
  // 锁定按账号隔离：输入框里填的账号被锁时才显示倒计时与禁用按钮
  const name = form.username.trim()
  return name && auth.isAccountLocked(name) ? auth.lockRemainingFor(name) : 0
})
const lockMinutes = computed(() => Math.ceil(lockRemaining.value / 60))

/** 只接受站内路径作为登录后的回跳目标，避免 //evil.com 之类的站外地址 */
function safeRedirect(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return fallback
  if (
    value === '/login' ||
    value.startsWith('/login?') ||
    value === '/admin-login' ||
    value.startsWith('/admin-login?')
  ) {
    return fallback
  }
  return value
}

const rules = computed<FormRules>(() => ({
  username: [
    {
      required: true,
      message: isAdminEntry.value ? '请输入管理员账号' : '请输入用户名',
      trigger: 'blur',
    },
  ],
  password: [
    { required: true, message: '请输入密码', trigger: 'blur' },
    { min: 6, message: '密码长度不能少于 6 位', trigger: 'blur' },
  ],
}))

async function handleSubmit(): Promise<void> {
  if (submitting.value) return
  formError.value = ''
  formErrorTrace.value = ''
  if (lockRemaining.value > 0) {
    formError.value = `账号已临时锁定，请 ${lockMinutes.value} 分钟后再试`
    return
  }
  // 提交态必须在 await 之前置位：validate() 是异步的，同步连点两次会绕过只读守卫
  submitting.value = true
  const valid = await formRef.value?.validate().catch(() => false)
  if (!valid) {
    submitting.value = false
    return
  }

  // 提交前记下入口与回跳目标：响应回来仍应按发起时的入口判断，不能误判角色或跳错页面
  const adminEntry = isAdminEntry.value
  const redirectQuery = route.query.redirect
  const seq = ++requestSeq

  try {
    const result = await auth.login(form.username, form.password)
    // 切换入口后到达的响应已过期：成功则清掉刚写入的会话，避免半截登录态
    if (seq !== requestSeq) {
      if (result.ok) await auth.logout()
      return
    }
    if (!result.ok) {
      // 锁定提示由上方 warning 倒计时条展示；写进 formError 会在解锁后残留成红色错误
      if (result.reason !== 'locked') {
        const message = safeErrorText(result.message, '登录失败，请稍后重试')
        formError.value = message
        const trace = safeTraceId(result.traceId)
        formErrorTrace.value = trace && !message.includes(trace) ? trace : ''
      }
      return
    }

    // 普通入口：管理员账号必须从「管理员登录」入口登录
    if (!adminEntry && auth.isAdmin) {
      await auth.logout()
      if (seq === requestSeq) formError.value = '该账号为管理员，请点击「管理员登录」后登录'
      return
    }

    // 管理员入口：非管理员账号登录成功后立即清会话，不放进后台
    if (adminEntry && !auth.isAdmin) {
      await auth.logout()
      if (seq === requestSeq) formError.value = '该账号没有管理员权限，请使用管理员账号登录'
      return
    }

    // 临时密码账号：后端只放行 /v1/auth/me、/v1/auth/password、/v1/auth/logout，
    // 必须先到个人中心改密，否则进入任何业务页都会被 403 拦住
    if (auth.mustChangePassword) {
      await router.replace({ name: 'profile', query: { tab: 'password' } })
      return
    }

    const fallback = adminEntry ? '/admin' : '/'
    const redirect = safeRedirect(redirectQuery, fallback)
    await router.replace(redirect)
  } catch (error) {
    if (seq === requestSeq) {
      const message =
        error instanceof Error
          ? `网络异常：${safeErrorText(error, '请检查网络后重试')}`
          : '网络异常，请检查网络后重试'
      formError.value = message
      const trace = safeTraceId((error as { traceId?: unknown } | null)?.traceId)
      formErrorTrace.value = trace && !message.includes(trace) ? trace : ''
    }
  } finally {
    submitting.value = false
  }
}

// 切换普通/管理员入口时作废在途请求并重置表单、校验状态与错误提示；
// 提交中入口切换在界面上被禁用，这里兜底浏览器前进/后退等程序化跳转。
// 不在这里复位 submitting：旧请求仍可能在途，若此时允许再次提交，旧的成功响应会清掉新登录的会话
watch(isAdminEntry, () => {
  requestSeq += 1
  form.username = ''
  form.password = ''
  formError.value = ''
  formErrorTrace.value = ''
  formRef.value?.clearValidate()
})

// 锁定期间启动倒计时，解锁后自动停掉；解锁后清掉可能残留的锁定类错误提示
watch(
  lockRemaining,
  (value) => {
    if (value > 0) startTimer()
    else {
      stopTimer()
      if (formError.value.includes('锁定')) formError.value = ''
    }
  },
  { immediate: true },
)

onBeforeUnmount(stopTimer)
</script>

<template>
  <div class="login">
    <el-card class="login__card" :class="{ 'login__card--admin': isAdminEntry }" shadow="never">
      <header class="login__head">
        <span class="login__logo" aria-hidden="true">
          <svg viewBox="0 0 48 48" width="40" height="40">
            <rect x="4" y="8" width="40" height="32" rx="6" fill="var(--color-primary)" />
            <rect x="10" y="16" width="20" height="3" rx="1.5" fill="#ffffff" opacity="0.9" />
            <rect x="10" y="23" width="28" height="3" rx="1.5" fill="#ffffff" opacity="0.65" />
            <rect x="10" y="30" width="14" height="3" rx="1.5" fill="#ffffff" opacity="0.45" />
          </svg>
        </span>
        <span v-if="isAdminEntry" class="login__mode">
          <el-icon aria-hidden="true"><Setting /></el-icon>
          管理控制台
        </span>
        <h1 class="login__title">{{ pageTitle }}</h1>
        <p class="login__subtitle">{{ pageSubtitle }}</p>
      </header>

      <el-form
        ref="formRef"
        class="login__form"
        :model="form"
        :rules="rules"
        :validate-on-rule-change="false"
        label-position="top"
        size="large"
        @submit.prevent="handleSubmit"
      >
        <el-form-item :label="isAdminEntry ? '管理员账号' : '用户名'" prop="username">
          <el-input
            id="login-username"
            v-model="form.username"
            :prefix-icon="User"
            :placeholder="isAdminEntry ? '请输入管理员账号' : '请输入用户名'"
            autocomplete="username"
          />
        </el-form-item>

        <el-form-item label="密码" prop="password">
          <el-input
            id="login-password"
            v-model="form.password"
            :prefix-icon="Lock"
            type="password"
            show-password
            placeholder="请输入密码（不少于 6 位）"
            autocomplete="current-password"
          />
        </el-form-item>

        <el-alert
          v-if="lockRemaining > 0"
          type="warning"
          :closable="false"
          show-icon
          :title="`连续 ${MAX_LOGIN_ATTEMPTS} 次登录失败，账号已锁定，请 ${lockMinutes} 分钟后再试`"
        />
        <el-alert
          v-else-if="formError"
          type="error"
          :closable="false"
          show-icon
          :title="formError"
        />
        <p v-if="formErrorTrace" class="login__trace" role="status">
          请求编号：{{ formErrorTrace }}
        </p>

        <el-button
          class="login__submit"
          type="primary"
          native-type="submit"
          :loading="submitting"
          :disabled="lockRemaining > 0"
        >
          {{ submitText }}
        </el-button>
      </el-form>

      <p class="login__hint">
        {{ pageHint }}
        <span class="login__lock-note">
          （连续 {{ MAX_LOGIN_ATTEMPTS }} 次失败将锁定 {{ LOCK_DURATION_MS / 60000 }} 分钟）
        </span>
      </p>

      <!-- 管理员入口：低调放在卡片右下角，普通用户无需关注；提交中禁用切换 -->
      <div class="login__foot">
        <span
          v-if="submitting"
          class="login__admin-entry login__admin-entry--disabled"
          role="link"
          aria-disabled="true"
        >
          <el-icon v-if="isAdminEntry" class="login__entry-icon" aria-hidden="true">
            <ArrowLeft />
          </el-icon>
          <span>{{ isAdminEntry ? '返回普通登录' : '管理员登录' }}</span>
          <el-icon
            v-if="!isAdminEntry"
            class="login__entry-icon login__entry-arrow"
            aria-hidden="true"
          >
            <ArrowRight />
          </el-icon>
        </span>
        <RouterLink v-else class="login__admin-entry" :to="switchTarget">
          <el-icon v-if="isAdminEntry" class="login__entry-icon" aria-hidden="true">
            <ArrowLeft />
          </el-icon>
          <span>{{ isAdminEntry ? '返回普通登录' : '管理员登录' }}</span>
          <el-icon
            v-if="!isAdminEntry"
            class="login__entry-icon login__entry-arrow"
            aria-hidden="true"
          >
            <ArrowRight />
          </el-icon>
        </RouterLink>
      </div>
    </el-card>
  </div>
</template>

<style scoped>
/* 规范模块一（6）：登录框居中、背景渐变 */
.login {
  position: relative;
  display: grid;
  place-items: center;
  min-height: 100vh;
  min-height: 100dvh;
  padding: var(--space-6) var(--space-4);
  overflow: hidden;
  background:
    radial-gradient(
      circle at 15% 20%,
      color-mix(in srgb, var(--color-primary) 16%, transparent),
      transparent 45%
    ),
    radial-gradient(
      circle at 85% 75%,
      color-mix(in srgb, var(--color-primary-light) 20%, transparent),
      transparent 50%
    ),
    linear-gradient(
      135deg,
      color-mix(in srgb, var(--color-primary-bg) 60%, var(--color-bg)) 0%,
      var(--color-primary-bg) 45%,
      color-mix(in srgb, var(--color-primary-bg) 40%, var(--color-bg)) 100%
    );
}

/* 细网格纹理向四周淡出，避免纯渐变背景显得空 */
.login::before {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(
      color-mix(in srgb, var(--color-primary) 4.5%, transparent) 1px,
      transparent 1px
    ),
    linear-gradient(
      90deg,
      color-mix(in srgb, var(--color-primary) 4.5%, transparent) 1px,
      transparent 1px
    );
  background-size: 44px 44px;
  content: '';
  mask-image: radial-gradient(ellipse at center, #000 0%, transparent 72%);
  pointer-events: none;
}

/* 右上角柔和光晕 */
.login::after {
  position: absolute;
  top: -120px;
  right: -80px;
  width: 320px;
  height: 320px;
  border-radius: 50%;
  background: radial-gradient(
    circle,
    color-mix(in srgb, var(--color-primary) 12%, transparent) 0%,
    transparent 70%
  );
  content: '';
  pointer-events: none;
}

.login__card {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 420px;
  overflow: hidden;
  border: none;
  border-radius: var(--radius-modal);
  box-shadow: var(--shadow-modal);
  animation: login-enter var(--duration-base) var(--ease-out) backwards;
}

/* 卡片顶部品牌色条：管理员入口用更深一档的蓝色作区分 */
.login__card::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 4px;
  background: linear-gradient(90deg, var(--color-primary) 0%, var(--color-primary-light) 100%);
  content: '';
}

.login__card--admin::before {
  background: linear-gradient(
    90deg,
    var(--color-primary-active) 0%,
    var(--color-primary-hover) 100%
  );
}

.login__card :deep(.el-card__body) {
  padding: var(--space-8) var(--space-8) var(--space-4);
}

.login__head {
  display: flex;
  flex-direction: column;
  align-items: center;
  margin-bottom: var(--space-6);
  text-align: center;
}

.login__logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: var(--radius-tag);
  background: linear-gradient(
    135deg,
    var(--color-primary-bg) 0%,
    var(--color-primary-bg-hover) 100%
  );
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-primary) 12%, transparent);
  line-height: 0;
}

.login__mode {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: var(--space-3);
  padding: 2px var(--space-3);
  border-radius: var(--radius-pill);
  background: var(--color-primary-active);
  color: var(--color-text-inverse);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-medium);
  line-height: 20px;
}

.login__title {
  margin: var(--space-3) 0 var(--space-1);
  color: var(--color-text);
  font-size: var(--font-size-h2);
  font-weight: var(--font-weight-bold);
  line-height: var(--line-height-heading);
}

.login__mode + .login__title {
  margin-top: var(--space-2);
}

.login__subtitle {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.login__form {
  display: grid;
  gap: var(--space-4);
}

.login__form :deep(.el-form-item) {
  margin-bottom: 0;
}

.login__form :deep(.el-form-item__label) {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
}

.login__submit {
  width: 100%;
  margin-top: var(--space-1);
  font-weight: var(--font-weight-medium);
  letter-spacing: 0.08em;
}

.login__hint {
  margin: var(--space-4) 0 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  line-height: 1.6;
  text-align: center;
}

.login__lock-note {
  display: block;
  margin-top: var(--space-1);
  color: var(--color-text-disabled);
}

/* 管理员入口：低调放在卡片右下角，普通用户无需关注 */
.login__foot {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--space-3);
}

.login__admin-entry {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-1);
  border-radius: var(--radius-base);
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
  text-decoration: none;
  transition: color var(--duration-base) var(--ease-out);
}

.login__admin-entry:not(.login__admin-entry--disabled):hover {
  color: var(--color-primary-active);
}

.login__admin-entry:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 2px;
}

.login__admin-entry--disabled {
  color: var(--color-text-disabled);
  cursor: not-allowed;
}

.login__entry-icon {
  font-size: var(--font-size-xs);
}

.login__entry-arrow {
  transition: transform var(--duration-base) var(--ease-out);
}

.login__admin-entry:not(.login__admin-entry--disabled):hover .login__entry-arrow {
  transform: translateX(2px);
}

@keyframes login-enter {
  from {
    opacity: 0;
    transform: translateY(var(--space-3));
  }

  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@media (max-width: 768px) {
  .login {
    padding: var(--space-4) var(--space-3);
  }

  .login__card {
    max-width: 400px;
  }

  .login__card :deep(.el-card__body) {
    padding: var(--space-6) var(--space-4);
  }
}

@media (max-width: 480px) {
  .login {
    padding: var(--space-3) var(--space-2);
  }

  .login__title {
    font-size: var(--font-size-h3);
  }
}
</style>
