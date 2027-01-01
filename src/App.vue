<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import AppNav from '@/components/AppNav.vue'
import { onPendingChange } from '@/api/http'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

// 401 清会话到跳转登录页之间保持原外壳，避免 RouterView 在 v-if/v-else 分支间重挂载再发业务请求。
const authRedirecting = ref(false)
// 登录页不显示侧边栏与顶部导航（也不显示账户名）。
// 初始导航完成前 route.name 还是 undefined，此时若先渲染 AppNav，
// 会在登录页触发一次无 token 的 /v1/notifications 轮询并留下 401 控制台错误。
// 公开的 /403 页在未登录时也不挂载 AppNav：导航挂载后依赖会话轮询通知，匿名请求会触发 401。
const showNav = computed(
  () =>
    route.name !== undefined &&
    route.meta.hideNav !== true &&
    (auth.isLoggedIn || authRedirecting.value),
)

// 全局请求进度条：并发请求用计数汇总，归零才收起（规范 2.2.1「接口请求 loading 自动显示」）
const pending = ref(0)
const stopPending = onPendingChange((count) => {
  pending.value = count
})

/** 任意接口返回 401 时统一清会话并回登录页，保留原目标便于登录后跳回 */
function handleUnauthorized(event: Event): void {
  const detail = (event as CustomEvent<{ token?: string } | undefined>).detail
  // 只作废发出该请求的会话：旧 token 的迟到 401 不能踢掉后来登录的新会话
  if (detail && typeof detail.token === 'string' && detail.token !== auth.token) return
  authRedirecting.value = true
  auth.clearSession()
  if (route.name !== 'login') {
    void router.replace({ name: 'login', query: { redirect: route.fullPath } }).finally(() => {
      authRedirecting.value = false
    })
  } else {
    authRedirecting.value = false
  }
}

onMounted(() => {
  window.addEventListener('insight:unauthorized', handleUnauthorized)
  if (auth.isLoggedIn) void auth.refreshProfile()
  // Element Plus pagination renders its page-size select without an accessible name.
  // Label every such combobox as soon as it appears so screen readers announce its purpose.
  labelPaginationSelects()
  paginationObserver = createPaginationObserver()
  paginationObserver.observe(document.body, { childList: true, subtree: true })
})

onBeforeUnmount(() => {
  stopPending()
  window.removeEventListener('insight:unauthorized', handleUnauthorized)
  paginationObserver?.disconnect()
  paginationObserver = null
})

function createPaginationObserver() {
  return new window.MutationObserver(labelPaginationSelects)
}

let paginationObserver: ReturnType<typeof createPaginationObserver> | null = null

function labelPaginationSelects(): void {
  document
    .querySelectorAll<HTMLInputElement>('.el-pagination .el-select__input:not([aria-label])')
    .forEach((input) => input.setAttribute('aria-label', '每页条数'))
  // ElInput does not forward role to its inner input; the search field exposes
  // aria-expanded/aria-controls for its suggestion listbox, so it must be a combobox.
  const searchInput = document.getElementById('search-input')
  if (searchInput && searchInput.getAttribute('role') !== 'combobox') {
    searchInput.setAttribute('role', 'combobox')
  }
}
</script>

<template>
  <el-config-provider :locale="zhCn">
    <div class="app">
      <div v-if="pending > 0" class="app__progress" role="progressbar" aria-label="加载中" />
      <a v-if="showNav" class="skip-link" href="#main-content">跳到主要内容</a>
      <AppNav v-if="showNav">
        <RouterView v-slot="{ Component }">
          <Transition name="fade" mode="out-in">
            <component :is="Component" />
          </Transition>
        </RouterView>
      </AppNav>

      <main v-else id="main-content" class="app__main" tabindex="-1">
        <RouterView v-slot="{ Component }">
          <Transition name="fade" mode="out-in">
            <component :is="Component" />
          </Transition>
        </RouterView>
      </main>
    </div>
  </el-config-provider>
</template>

<style scoped>
.app {
  min-height: 100vh;
}

.app__main {
  min-height: 100vh;
}

/* 顶部不定长进度条：只在有请求在飞时出现，避免每次切页都闪一下 */
.app__progress {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 100;
  width: 100%;
  height: 2px;
  background: var(--color-primary);
  animation: app-progress 1.1s ease-in-out infinite;
}

@keyframes app-progress {
  0% {
    transform: translateX(-100%) scaleX(0.4);
  }

  100% {
    transform: translateX(100%) scaleX(0.6);
  }
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity var(--duration-base) var(--ease-out);
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
