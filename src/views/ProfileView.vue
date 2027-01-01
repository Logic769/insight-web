<script setup lang="ts">
/**
 * 个人中心。
 * 对照规范 2.2.1（二）模块六：
 * （1）个人信息区：头像、姓名、部门、账号创建时间（来自 /v1/auth/me）
 * （2）我的收藏：展示 /v1/me/favorites，支持取消收藏与批量操作
 * （3）浏览历史：/v1/me/history，按时间倒序，支持清空
 * （4）个性化设置：关注领域、消息推送开关、推送时间偏好，保存到 /v1/me/preferences
 * （5）修改密码：验证原密码，新密码满足大小写+数字+特殊字符且 ≥8 位（后端校验）
 *
 * WP7 状态契约：favoritesState / historyState 明确 initialLoading / refreshing / loaded /
 * empty / partial / error / forbidden；保留旧内容时提示「更新失败，显示上次结果」。
 * 收藏取消以服务端 removed 结果为准：HTTP 成功但 removed=false 不扣总数、不移除条目。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
// 显式 import 不会被 ElementPlusResolver 注入样式，必须手动引入 message 的 CSS。
import 'element-plus/es/components/message/style/css'
import { useAuthStore } from '@/stores/auth'
import { useNarrowViewport } from '@/composables/useNarrowViewport'
import { categoryName } from '@/constants/categories'
import { formatLocalDateTime, formatRelativeTime } from '@/utils/format'
import { mapWithConcurrency } from '@/utils/concurrency'
import AppPager from '@/components/AppPager.vue'
import EmptyState from '@/components/EmptyState.vue'
import { HttpError, isCanceledError, recoveryActionText } from '@/api/http'
import { safeErrorText } from '@/utils/safeMessage'
import { forbiddenMessage, forbiddenStatusOf, type PageState } from '@/utils/pageState'
import {
  batchRemoveFavorites,
  clearHistory as clearHistoryApi,
  createIdempotencyKey,
  getPreferences,
  listFavorites,
  listHistory,
  removeFavorite,
  savePreferences as savePreferencesApi,
  type BatchDeleteResponse,
  type FavoriteItem,
  type HistoryItem,
  type Preferences as ApiPreferences,
  type RemoveFavoriteResult,
} from '@/api/account'
import { formatTotalLabel, type TotalScope } from '@/utils/pagination'
import { changePassword } from '@/api/auth'
import { listIndustries, type IndustryStat } from '@/api/industries'
import { passwordRules } from '@/utils/password'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()
const { isNarrow } = useNarrowViewport()

type TabKey = 'favorites' | 'history' | 'settings' | 'password'
const TAB_KEYS: TabKey[] = ['favorites', 'history', 'settings', 'password']

function tabFromQuery(raw: unknown): TabKey {
  return typeof raw === 'string' && (TAB_KEYS as readonly string[]).includes(raw)
    ? (raw as TabKey)
    : 'favorites'
}

const activeTab = ref<TabKey>(tabFromQuery(route.query.tab))

// URL 上的 tab 是唯一真相：前进/后退或外部改 query 时同步到当前页签；
// 非法值回退默认页签并规范化 URL，保留其它 query 参数
watch(
  () => route.query.tab,
  (raw) => {
    const next = tabFromQuery(raw)
    if (next !== activeTab.value) activeTab.value = next
    if (raw !== undefined && next !== raw) {
      void router.replace({ query: { ...route.query, tab: next } })
    }
  },
  { immediate: true },
)

// 点击页签时回写 URL（保留其它 query），不产生重复导航
watch(activeTab, (tab) => {
  if (route.query.tab === tab) return
  void router.replace({ query: { ...route.query, tab } })
})

// ── 收藏 / 历史列表状态 ────────────────────────────────
const FAVORITE_REMOVE_CONCURRENCY = 4
const favorites = ref<FavoriteItem[]>([])
const history = ref<HistoryItem[]>([])
const selectedIds = ref<string[]>([])
const favoritesLoading = ref(false)
const favoritesLoaded = ref(false)
const favoritesError = ref('')
const favoritesForbidden = ref<401 | 403 | 0>(0)
const favoritesStale = ref(false)
const historyLoading = ref(false)
const historyLoaded = ref(false)
const historyError = ref('')
const historyForbidden = ref<401 | 403 | 0>(0)
const historyStale = ref(false)
const historyClearing = ref(false)
const historyActionError = ref('')
const confirmingClearHistory = ref(false)
const favoritesTotal = ref(0)
const historyTotal = ref(0)
const favoritesTotalScope = ref<TotalScope | undefined>(undefined)
const historyTotalScope = ref<TotalScope | undefined>(undefined)
const favoritesHasMore = ref(false)
const historyHasMore = ref(false)
const PAGE_SIZE_OPTIONS = [10, 20, 50]
const favoritesPage = ref(1)
const favoritesPageSize = ref(20)
const historyPage = ref(1)
const historyPageSize = ref(20)
const favoritesBasePages = computed(() =>
  Math.max(1, Math.ceil(favoritesTotal.value / favoritesPageSize.value)),
)
const historyBasePages = computed(() =>
  Math.max(1, Math.ceil(historyTotal.value / historyPageSize.value)),
)
const favoritesTotalIsLowerBound = computed(() => favoritesTotalScope.value !== 'exact')
const historyTotalIsLowerBound = computed(() => historyTotalScope.value !== 'exact')
const favoritesTotalPages = computed(
  () =>
    favoritesBasePages.value + (favoritesTotalIsLowerBound.value && favoritesHasMore.value ? 1 : 0),
)
const historyTotalPages = computed(
  () => historyBasePages.value + (historyTotalIsLowerBound.value && historyHasMore.value ? 1 : 0),
)
const favoritesTotalText = computed(() =>
  formatTotalLabel(favoritesTotal.value, favoritesTotalScope.value),
)
const historyHintText = computed(() =>
  historyTotalIsLowerBound.value
    ? `最近浏览${formatTotalLabel(historyTotal.value, historyTotalScope.value)}`
    : `最近浏览 ${historyTotal.value} 条`,
)
let favoritesRequestId = 0
let historyRequestId = 0
let favoritesController: AbortController | null = null
let historyController: AbortController | null = null
/** 当前列表数据实际所属的页/页大小：加载失败时把页码回退到这里，避免页码与旧数据错位 */
let favoritesLoadedPage = 1
let favoritesLoadedPageSize = 20
let historyLoadedPage = 1
let historyLoadedPageSize = 20

const favoritesRefreshing = computed(() => favoritesLoading.value && favoritesLoaded.value)
const historyRefreshing = computed(() => historyLoading.value && historyLoaded.value)
const favoritesState = computed<PageState>(() => {
  if (favoritesForbidden.value) return 'forbidden'
  if (favoritesLoading.value && !favoritesLoaded.value) return 'initialLoading'
  if (favoritesRefreshing.value) return 'refreshing'
  if (favoritesStale.value || failedFavoriteOps.value.length > 0) return 'partial'
  if (favoritesError.value && !favoritesLoaded.value) return 'error'
  if (favoritesLoaded.value && favoritesTotal.value === 0) return 'empty'
  if (favoritesLoaded.value) return 'loaded'
  return 'initialLoading'
})
const historyState = computed<PageState>(() => {
  if (historyForbidden.value) return 'forbidden'
  if (historyLoading.value && !historyLoaded.value) return 'initialLoading'
  if (historyRefreshing.value) return 'refreshing'
  if (historyStale.value) return 'partial'
  if (historyError.value && !historyLoaded.value) return 'error'
  if (historyLoaded.value && historyTotal.value === 0) return 'empty'
  if (historyLoaded.value) return 'loaded'
  return 'initialLoading'
})

function flash(message: string): void {
  ElMessage({
    message,
    type: message.includes('失败') ? 'error' : 'success',
    duration: 2500,
    showClose: true,
  })
}

function describeError(error: unknown): string {
  return safeErrorText(error, error instanceof HttpError ? recoveryActionText(error) : '请求失败')
}

function goLogin(): void {
  void router.push({ path: '/login', query: { redirect: route.fullPath } }).catch(() => undefined)
}

/** 列表代次：每次 load 开始递增，用于判断写操作期间是否发生了分页/刷新 */
let favoritesListEpoch = 0
/** 进行中的收藏写操作计数与对账标记（所有写操作共享并发槽） */
let favoritesMutationActive = 0
let favoritesReconcilePending = false
let favoriteSlotActive = 0
const favoriteSlotWaiters: Array<() => void> = []

async function acquireFavoriteSlot(): Promise<void> {
  if (favoriteSlotActive < FAVORITE_REMOVE_CONCURRENCY) {
    favoriteSlotActive += 1
    return
  }
  await new Promise<void>((resolve) => favoriteSlotWaiters.push(resolve))
}

function releaseFavoriteSlot(): void {
  const next = favoriteSlotWaiters.shift()
  if (next) next()
  else favoriteSlotActive = Math.max(0, favoriteSlotActive - 1)
}

async function loadFavorites(): Promise<void> {
  favoritesListEpoch += 1
  favoritesController?.abort()
  const controller = new AbortController()
  favoritesController = controller
  const requestId = ++favoritesRequestId
  favoritesLoading.value = true
  favoritesError.value = ''
  favoritesForbidden.value = 0
  try {
    const result = await listFavorites(
      favoritesPageSize.value,
      (favoritesPage.value - 1) * favoritesPageSize.value,
      { signal: controller.signal },
    )
    if (requestId !== favoritesRequestId || controller.signal.aborted) return
    // 删掉当前页最后一条后页码可能越界：回到最后一页重取
    const lastPage = Math.max(1, Math.ceil(result.total / favoritesPageSize.value))
    if (result.items.length === 0 && result.total > 0 && favoritesPage.value > lastPage) {
      favoritesPage.value = lastPage
      await loadFavorites()
      return
    }
    if (result.total === 0 && favoritesPage.value !== 1) favoritesPage.value = 1
    favorites.value = result.items
    favoritesTotal.value = result.total
    favoritesTotalScope.value = result.totalScope
    favoritesHasMore.value = result.hasMore === true
    favoritesLoaded.value = true
    favoritesStale.value = false
    favoritesLoadedPage = favoritesPage.value
    favoritesLoadedPageSize = favoritesPageSize.value
    const visibleIds = new Set(result.items.map((item) => item.article_id))
    selectedIds.value = selectedIds.value.filter((id) => visibleIds.has(id))
    const hadFailures = failedFavoriteOps.value.length > 0
    failedFavoriteOps.value = failedFavoriteOps.value.filter((op) => visibleIds.has(op.id))
    // 翻页/刷新后失败项不在当前页：同步清掉结果文案，避免「失败项列表已消失但文案仍说失败」
    if (hadFailures && failedFavoriteOps.value.length === 0) favoriteActionMessage.value = ''
  } catch (error) {
    if (requestId !== favoritesRequestId || controller.signal.aborted || isCanceledError(error)) {
      return
    }
    const forbiddenCode = forbiddenStatusOf(error)
    if (forbiddenCode) {
      favoritesForbidden.value = forbiddenCode
      favoritesError.value = forbiddenMessage(forbiddenCode, '收藏')
    } else {
      favoritesError.value = describeError(error)
    }
    if (favoritesLoaded.value) {
      favoritesStale.value = true
      favoritesPage.value = favoritesLoadedPage
      favoritesPageSize.value = favoritesLoadedPageSize
    }
  } finally {
    if (requestId === favoritesRequestId) {
      favoritesLoading.value = false
      if (favoritesController === controller) favoritesController = null
    }
  }
}

async function loadHistory(): Promise<void> {
  historyController?.abort()
  const controller = new AbortController()
  historyController = controller
  const requestId = ++historyRequestId
  historyLoading.value = true
  historyError.value = ''
  historyForbidden.value = 0
  historyActionError.value = ''
  try {
    const result = await listHistory(
      historyPageSize.value,
      (historyPage.value - 1) * historyPageSize.value,
      { signal: controller.signal },
    )
    if (requestId !== historyRequestId || controller.signal.aborted) return
    const lastPage = Math.max(1, Math.ceil(result.total / historyPageSize.value))
    if (result.items.length === 0 && result.total > 0 && historyPage.value > lastPage) {
      historyPage.value = lastPage
      await loadHistory()
      return
    }
    if (result.total === 0 && historyPage.value !== 1) historyPage.value = 1
    history.value = result.items
    historyTotal.value = result.total
    historyTotalScope.value = result.totalScope
    historyHasMore.value = result.hasMore === true
    historyLoaded.value = true
    historyStale.value = false
    historyLoadedPage = historyPage.value
    historyLoadedPageSize = historyPageSize.value
  } catch (error) {
    if (requestId !== historyRequestId || controller.signal.aborted || isCanceledError(error)) {
      return
    }
    const forbiddenCode = forbiddenStatusOf(error)
    if (forbiddenCode) {
      historyForbidden.value = forbiddenCode
      historyError.value = forbiddenMessage(forbiddenCode, '浏览历史')
    } else {
      historyError.value = describeError(error)
    }
    if (historyLoaded.value) {
      historyStale.value = true
      historyPage.value = historyLoadedPage
      historyPageSize.value = historyLoadedPageSize
    }
  } finally {
    if (requestId === historyRequestId) {
      historyLoading.value = false
      if (historyController === controller) historyController = null
    }
  }
}

function changeFavoritesPage(page: number): void {
  if (favoritesForbidden.value) return
  if (page < 1 || page > favoritesTotalPages.value || page === favoritesPage.value) return
  favoritesPage.value = page
  selectedIds.value = []
  confirmingBatchRemove.value = false
  void loadFavorites()
}

function changeFavoritesPageSize(size: number): void {
  if (favoritesForbidden.value) return
  if (size === favoritesPageSize.value) return
  favoritesPageSize.value = size
  favoritesPage.value = 1
  selectedIds.value = []
  confirmingBatchRemove.value = false
  void loadFavorites()
}

function changeHistoryPage(page: number): void {
  if (historyForbidden.value) return
  if (page < 1 || page > historyTotalPages.value || page === historyPage.value) return
  historyPage.value = page
  confirmingClearHistory.value = false
  void loadHistory()
}

function changeHistoryPageSize(size: number): void {
  if (historyForbidden.value) return
  if (size === historyPageSize.value) return
  historyPageSize.value = size
  historyPage.value = 1
  confirmingClearHistory.value = false
  void loadHistory()
}

onMounted(() => {
  void loadFavorites()
  void loadHistory()
})

onBeforeUnmount(() => {
  favoritesController?.abort()
  favoritesController = null
  historyController?.abort()
  historyController = null
  favoritesRequestId += 1
  historyRequestId += 1
})

// ── 个人信息 ───────────────────────────────────────────
const createdAt = computed(() =>
  auth.user?.created_at ? formatLocalDateTime(auth.user.created_at) : '—',
)
const department = computed(() => auth.user?.department || '—')
const avatarText = computed(() =>
  auth.displayName ? auth.displayName.charAt(0).toUpperCase() : '?',
)

// ── 收藏 ───────────────────────────────────────────────
interface FavoriteFailure {
  id: string
  title: string
  reason: string
  /** false 表示该项不可重试（如 invalid）；缺省按可重试处理以兼容旧路径 */
  retryable?: boolean
}
const pendingFavoriteIds = ref<string[]>([])
const failedFavoriteOps = ref<FavoriteFailure[]>([])
/** 批删失败项复用同一 Idempotency-Key：超时/503 后重试不能丢失首次结果 */
const failedFavoriteKeys = new Map<string, string>()
/** 记录失败批次的原始请求体（article_ids）与 key：重放必须同 key 同 body，单条重试也要展开原批次 */
interface FailedBatchContext {
  key: string
  ids: string[]
}
const failedBatchContexts = new Map<string, FailedBatchContext>()
function clearFailedBatchState(ids: string[]): void {
  for (const id of ids) {
    failedFavoriteKeys.delete(id)
    failedBatchContexts.delete(id)
  }
}
const favoriteRemoving = ref(false)
const favoriteActionMessage = ref('')
const favoriteActionTone = ref<'success' | 'warning' | 'error'>('success')
const confirmingBatchRemove = ref(false)
const retryableFavoriteFailures = computed(() =>
  failedFavoriteOps.value.filter((op) => op.retryable !== false),
)

const allSelected = computed(
  () => favorites.value.length > 0 && selectedIds.value.length === favorites.value.length,
)

function isFavoritePending(id: string): boolean {
  return pendingFavoriteIds.value.includes(id)
}

function setFavoritePending(ids: string[], pending: boolean): void {
  const next = new Set(pendingFavoriteIds.value)
  for (const id of ids) {
    if (pending) next.add(id)
    else next.delete(id)
  }
  pendingFavoriteIds.value = [...next]
}

function toggleSelect(id: string): void {
  if (favoritesForbidden.value) return
  const index = selectedIds.value.indexOf(id)
  if (index >= 0) selectedIds.value.splice(index, 1)
  else selectedIds.value.push(id)
  confirmingBatchRemove.value = false
}

function toggleSelectAll(): void {
  if (favoritesForbidden.value) return
  selectedIds.value = allSelected.value ? [] : favorites.value.map((item) => item.article_id)
  confirmingBatchRemove.value = false
}

type RemoveOutcome =
  { id: string; ok: true; removed: boolean } | { id: string; ok: false; error: unknown }

function batchItemFailureReason(status: string, code: string | null): string {
  if (status === 'invalid' || code === 'invalid_article_id') return '无效的文章 ID（服务端未删除）'
  if (code === 'db_busy') return '数据库繁忙，请稍后重试'
  if (code === 'idempotency_key_conflict') return '操作冲突，请刷新后重试'
  return '服务端未确认移除（removed 不为 true）'
}

/** 旧测试/旧模块 mock 可能没有导出 batchRemoveFavorites：缺失时走逐条 DELETE 灰度回退 */
function canUseBatchRemoveApi(): boolean {
  try {
    return typeof batchRemoveFavorites === 'function'
  } catch {
    return false
  }
}

async function removeFavorites(ids: string[]): Promise<void> {
  if (ids.length === 0 || favoritesForbidden.value) return
  const visibleIds = new Set(favorites.value.map((item) => item.article_id))
  let targets = [...new Set(ids)].filter((id) => visibleIds.has(id) && !isFavoritePending(id))
  if (targets.length === 0) return
  // 多失败批次/混合新选择：按失败上下文分组串行重试，保证每组都使用各自原 key + 原请求体
  const selectedContexts = new Map<string, FailedBatchContext>()
  for (const id of targets) {
    const context = failedBatchContexts.get(id)
    if (context) selectedContexts.set(context.key, context)
  }
  const freshTargets = targets.filter((id) => !failedBatchContexts.has(id))
  if (selectedContexts.size > 1 || (selectedContexts.size > 0 && freshTargets.length > 0)) {
    const groups: string[][] = []
    for (const context of selectedContexts.values()) {
      const groupIds = context.ids.filter((id) => visibleIds.has(id) && !isFavoritePending(id))
      if (groupIds.length > 0) groups.push(groupIds)
    }
    if (freshTargets.length > 0) groups.push(freshTargets)
    for (const groupIds of groups) {
      await removeFavorites(groupIds)
    }
    return
  }
  // 来自失败批次（503/超时结果未知）的项：单条重试也要展开原批次请求体并复用原 key（同 key 同 body 才能命中重放）
  const replayContext = targets
    .map((id) => failedBatchContexts.get(id))
    .find((context): context is FailedBatchContext => Boolean(context))
  if (replayContext) {
    const expanded = replayContext.ids.filter((id) => visibleIds.has(id) && !isFavoritePending(id))
    targets = [...new Set([...targets, ...expanded])]
  }
  const requestBatchIds = replayContext ? [...replayContext.ids] : targets
  const isBatch = targets.length > 1 || Boolean(replayContext)
  const useBatchApi = isBatch && canUseBatchRemoveApi()
  if (isBatch && favoriteRemoving.value) return
  if (isBatch) favoriteRemoving.value = true
  confirmingBatchRemove.value = false
  favoriteActionMessage.value = ''
  setFavoritePending(targets, true)
  // 记录写操作开始时的列表代次与加载状态：期间若发生翻页/刷新，列表响应可能已包含本次删除结果，
  // 此时禁止本地再次扣减总数，改为所有写操作结束后按服务端事实重新拉取当前有效页。
  const epochAtStart = favoritesListEpoch
  const listLoadingAtStart = favoritesLoading.value
  favoritesMutationActive += 1
  const titles = new Map(favorites.value.map((item) => [item.article_id, item.title]))
  const removedIds: string[] = []
  const absentIds: string[] = []
  const failures: FavoriteFailure[] = []
  let batchFavoriteTotal: number | null = null
  let batchTone: 'success' | 'warning' | 'error' | null = null
  let batchMessage = ''
  let reconcileAfterBatch = false
  try {
    if (useBatchApi) {
      const existingKeys = new Set(
        targets
          .map((id) => failedFavoriteKeys.get(id))
          .filter((key): key is string => typeof key === 'string' && key !== ''),
      )
      const reuseKey =
        replayContext?.key ??
        (existingKeys.size === 1 && targets.every((id) => failedFavoriteKeys.has(id))
          ? [...existingKeys][0]!
          : undefined)
      const idempotencyKey = reuseKey ?? createIdempotencyKey('fav')
      let response: BatchDeleteResponse | null = null
      try {
        response = await batchRemoveFavorites(requestBatchIds, { idempotencyKey })
      } catch (error) {
        const retryable =
          error instanceof HttpError
            ? error.retryable ||
              error.recoveryClass === 'retry_later' ||
              error.recoveryClass === 'retry_wait'
            : true
        const reason = describeError(error)
        for (const id of targets) {
          failures.push({ id, title: titles.get(id) ?? id, reason, retryable })
          if (retryable) {
            failedFavoriteKeys.set(id, idempotencyKey)
            failedBatchContexts.set(id, { key: idempotencyKey, ids: requestBatchIds })
          } else {
            clearFailedBatchState([id])
          }
        }
        batchTone = retryable ? 'warning' : 'error'
        batchMessage = retryable
          ? `取消收藏结果未确认：本次未变更列表（${reason}），可重试或刷新对账`
          : `取消收藏失败：${reason}`
      }
      if (response) {
        // 200 响应已由服务端提交并缓存；该批次的失败/无效项重试属于新操作，不复用旧 key
        clearFailedBatchState([...new Set([...targets, ...requestBatchIds])])
        const byId = new Map<string, BatchDeleteResponse['results'][number]>()
        for (const item of response.results) {
          if (!byId.has(item.article_id)) byId.set(item.article_id, item)
        }
        let missingResult = false
        let hasUnconfirmed = false
        for (const id of targets) {
          const item = byId.get(id)
          if (!item) {
            missingResult = true
            failures.push({
              id,
              title: titles.get(id) ?? id,
              reason: '服务端未返回该条结果，未确认删除',
              retryable: true,
            })
          } else if (item.removed === true) {
            removedIds.push(id)
          } else if (item.status === 'already_absent') {
            absentIds.push(id)
          } else {
            const retryable = item.retryable === true
            if (item.code === 'unconfirmed_remove') hasUnconfirmed = true
            failures.push({
              id,
              title: titles.get(id) ?? id,
              reason: batchItemFailureReason(item.status, item.code),
              retryable,
            })
          }
        }
        const removedCount =
          typeof response.removed_count === 'number' ? response.removed_count : removedIds.length
        const notRemovedCount =
          typeof response.not_removed_count === 'number'
            ? response.not_removed_count
            : Math.max(0, response.unique_count - removedCount)
        if (
          typeof response.favorite_total === 'number' &&
          Number.isFinite(response.favorite_total)
        ) {
          batchFavoriteTotal = response.favorite_total
        }
        if (batchFavoriteTotal === null && (absentIds.length > 0 || hasUnconfirmed)) {
          reconcileAfterBatch = true
        }
        // >100 分块后续块失败：保留失败块上下文用于同 key 同 body 重放，并触发刷新对账
        for (const chunkFailure of response.chunk_failures ?? []) {
          for (const id of chunkFailure.article_ids) {
            if (!titles.has(id)) continue
            failedFavoriteKeys.set(id, chunkFailure.idempotency_key)
            failedBatchContexts.set(id, {
              key: chunkFailure.idempotency_key,
              ids: [...chunkFailure.article_ids],
            })
          }
          if (chunkFailure.code === 'unconfirmed_remove') reconcileAfterBatch = true
        }
        if (response.results.length === 0 || missingResult) reconcileAfterBatch = true
        batchTone = failures.length > 0 ? (removedIds.length > 0 ? 'warning' : 'error') : 'success'
        const outcomeWord =
          failures.length === 0
            ? absentIds.length > 0
              ? '已对账'
              : '成功'
            : removedIds.length > 0
              ? '部分成功'
              : '未成功'
        batchMessage = `取消收藏${outcomeWord}：实际删除 ${removedCount} / 未删除 ${notRemovedCount}（成功 ${removedIds.length} / 未变更 ${absentIds.length} / 无效或失败 ${failures.length}）${response.idempotent_replay ? '；服务端幂等重放' : ''}`
      }
    } else {
      const outcomes = await mapWithConcurrency(
        targets,
        FAVORITE_REMOVE_CONCURRENCY,
        async (id): Promise<RemoveOutcome> => {
          await acquireFavoriteSlot()
          try {
            const result: RemoveFavoriteResult | undefined = await removeFavorite(id)
            // 只有服务端明确返回 removed === true 才确认移除；空响应/缺字段不乐观扣减
            return { id, ok: true, removed: result?.removed === true }
          } catch (error) {
            return { id, ok: false, error }
          } finally {
            releaseFavoriteSlot()
          }
        },
      )
      for (const outcome of outcomes) {
        clearFailedBatchState([outcome.id])
        if (outcome.ok && outcome.removed) {
          removedIds.push(outcome.id)
        } else if (outcome.ok) {
          failures.push({
            id: outcome.id,
            title: titles.get(outcome.id) ?? outcome.id,
            reason: '服务端未确认移除（removed 不为 true）',
          })
        } else {
          failures.push({
            id: outcome.id,
            title: titles.get(outcome.id) ?? outcome.id,
            reason: describeError(outcome.error),
          })
        }
      }
    }
  } finally {
    setFavoritePending(targets, false)
    if (isBatch) favoriteRemoving.value = false
  }
  const removableIds = [...removedIds, ...absentIds]
  const listTouchedDuringMutation =
    listLoadingAtStart || favoritesLoading.value || favoritesListEpoch !== epochAtStart
  try {
    if (!listTouchedDuringMutation) {
      if (removableIds.length) {
        const removableSet = new Set(removableIds)
        favorites.value = favorites.value.filter((item) => !removableSet.has(item.article_id))
        selectedIds.value = selectedIds.value.filter((id) => !removableSet.has(id))
      }
      if (batchFavoriteTotal !== null) {
        favoritesTotal.value = Math.max(0, batchFavoriteTotal)
        favoritesTotalScope.value = 'exact'
        favoritesHasMore.value = false
      } else if (removedIds.length) {
        favoritesTotal.value = Math.max(0, favoritesTotal.value - removedIds.length)
      }
    } else if (removableIds.length) {
      // 列表在写操作期间被重新加载：其 total/items 可能已含本次删除，不重复扣减，结束后统一对账
      favoritesReconcilePending = true
    } else if (batchFavoriteTotal !== null) {
      // 列表在写期间已重载：服务端总数仍需在批次结束后以最新列表为准
      favoritesReconcilePending = true
    }
    const targetSet = new Set(targets)
    failedFavoriteOps.value = [
      ...failedFavoriteOps.value.filter((op) => !targetSet.has(op.id)),
      ...failures,
    ]
    if (batchTone && batchMessage) {
      favoriteActionTone.value = batchTone
      favoriteActionMessage.value = batchMessage
      flash(batchMessage)
    } else {
      const successCount = removedIds.length
      const failureCount = failedFavoriteOps.value.length
      const newFailureCount = failures.length
      favoriteActionTone.value =
        failureCount === 0 ? 'success' : successCount === 0 ? 'error' : 'warning'
      favoriteActionMessage.value = `${newFailureCount === 0 && failureCount === 0 ? '取消收藏成功' : successCount === 0 ? '取消收藏失败' : '取消收藏部分成功'}：成功 ${successCount} / 失败 ${failureCount}`
      flash(favoriteActionMessage.value)
    }
  } finally {
    favoritesMutationActive = Math.max(0, favoritesMutationActive - 1)
    if (favoritesMutationActive === 0) {
      if (favoritesReconcilePending) {
        favoritesReconcilePending = false
        void loadFavorites()
      } else if (reconcileAfterBatch) {
        void loadFavorites()
      } else if (removableIds.length && !listTouchedDuringMutation) {
        // 本页被删空但还有其它页：重取当前页或回退到上一页，不能直接显示「还没有收藏」
        if (favorites.value.length === 0 && favoritesTotal.value > 0) {
          void loadFavorites()
        } else if (favoritesTotal.value === 0) {
          favoritesPage.value = 1
        }
      }
    }
  }
}
function removeOne(id: string): void {
  if (favoritesForbidden.value || isFavoritePending(id)) return
  void removeFavorites([id])
}

function confirmBatchRemove(): void {
  void removeFavorites([...selectedIds.value])
}

function retryFailedFavorites(): void {
  if (favoritesForbidden.value || favoriteRemoving.value) return
  const retryable = retryableFavoriteFailures.value.map((op) => op.id)
  if (retryable.length === 0) return
  void removeFavorites(retryable)
}

// ── 浏览历史 ───────────────────────────────────────────
async function clearHistory(): Promise<void> {
  if (historyForbidden.value || historyClearing.value) return
  historyClearing.value = true
  historyActionError.value = ''
  try {
    await clearHistoryApi()
    historyController?.abort()
    historyController = null
    historyRequestId += 1
    history.value = []
    historyTotal.value = 0
    historyPage.value = 1
    historyLoaded.value = true
    historyStale.value = false
    historyError.value = ''
    historyForbidden.value = 0
    confirmingClearHistory.value = false
    flash('浏览历史已清空')
  } catch (error) {
    historyActionError.value = `清空失败：${describeError(error)}`
    flash(historyActionError.value)
  } finally {
    historyClearing.value = false
  }
}

// ── 个性化设置 ─────────────────────────────────────────
/**
 * 关注领域候选来自受控行业词表（/v1/industries）。
 * 后端 preferences.industries 进入推荐画像的 industry 维度，与文章 industry 字段比对，
 * 必须用行业 id（next_gen_it、new_energy…），不能用一级分类 id。
 */
const industryOptions = ref<IndustryStat[]>([])
const industriesError = ref('')

async function loadIndustries(): Promise<void> {
  try {
    industryOptions.value = await listIndustries()
    industriesError.value = ''
  } catch (error) {
    industriesError.value = `关注领域加载失败：${describeError(error)}`
  }
}

interface PreferencesForm {
  fields: string[]
  notifyEnabled: boolean
  // el-time-picker 清空时回传 null，不是空串
  notifyTime: string | null
}

const preferences = ref<PreferencesForm>({
  fields: [],
  notifyEnabled: true,
  notifyTime: '09:00',
})
const preferencesLoading = ref(false)
const preferencesError = ref('')
const preferencesSaving = ref(false)
/** 用户是否已动过表单：已动过时后台重拉不得覆盖未保存的编辑 */
let preferencesDirty = false
/** 请求序号：慢 GET 在保存之后返回时不能把表单恢复成旧值 */
let preferencesRequestId = 0
const preferencesLoaded = ref(false)

function applyPreferences(payload: ApiPreferences): void {
  preferences.value = {
    fields: Array.isArray(payload.industries) ? [...payload.industries] : [],
    notifyEnabled: payload.push_enabled !== false,
    notifyTime: payload.digest_time || '09:00',
  }
}

async function loadPreferences(): Promise<void> {
  // 首次加载成功前（含失败后）每次进入设置都重试；成功后同一会话不重复拉取，
  // 免得切走再切回把用户未保存的勾选冲掉
  if (preferencesLoaded.value) return
  const requestId = ++preferencesRequestId
  preferencesLoading.value = true
  preferencesError.value = ''
  try {
    const payload = await getPreferences()
    if (requestId !== preferencesRequestId) return
    if (!preferencesDirty) applyPreferences(payload)
    preferencesLoaded.value = true
  } catch (error) {
    if (requestId === preferencesRequestId) {
      preferencesError.value = `读取设置失败：${describeError(error)}`
      flash(preferencesError.value)
    }
  } finally {
    if (requestId === preferencesRequestId) preferencesLoading.value = false
  }
}

function markPreferencesDirty(): void {
  preferencesDirty = true
}

watch(
  activeTab,
  (key) => {
    if (key === 'settings') {
      void loadPreferences()
      if (!industryOptions.value.length) void loadIndustries()
    }
  },
  { immediate: true },
)

async function savePreferences(): Promise<void> {
  if (preferencesSaving.value) return
  // 未成功读取服务端偏好前禁止保存，避免用默认值覆盖服务端设置
  if (!preferencesLoaded.value) return
  const digest = (preferences.value.notifyTime ?? '').trim()
  if (!digest) {
    flash('保存失败：请选择推送时间')
    return
  }
  preferencesSaving.value = true
  try {
    const saved = await savePreferencesApi({
      industries: [...preferences.value.fields],
      push_enabled: preferences.value.notifyEnabled,
      digest_time: digest,
    })
    // 作废任何在途的 GET，避免旧响应把刚保存的表单恢复成旧值
    preferencesRequestId += 1
    preferencesLoading.value = false
    preferencesDirty = false
    preferencesLoaded.value = true
    applyPreferences(saved)
    flash('设置已保存，已即时生效')
  } catch (error) {
    flash(`保存失败：${describeError(error)}`)
  } finally {
    preferencesSaving.value = false
  }
}

// ── 修改密码 ───────────────────────────────────────────
const oldPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const passwordError = ref('')
const passwordSubmitting = ref(false)

/** 规范：新密码需满足 大小写 + 数字 + 特殊字符，≥8 位（判定口径见 utils/password） */
const passwordCheckList = computed(() => passwordRules(newPassword.value))
const passwordValid = computed(() => passwordCheckList.value.every((item) => item.ok))

async function submitPassword(): Promise<void> {
  passwordError.value = ''
  if (!oldPassword.value) {
    passwordError.value = '请输入原密码'
    return
  }
  if (!passwordValid.value) {
    passwordError.value = '新密码不符合复杂度要求'
    return
  }
  if (newPassword.value === oldPassword.value) {
    passwordError.value = '新密码不能与原密码相同'
    return
  }
  if (newPassword.value !== confirmPassword.value) {
    passwordError.value = '两次输入的新密码不一致'
    return
  }
  passwordSubmitting.value = true
  try {
    await changePassword({ current_password: oldPassword.value, new_password: newPassword.value })
    oldPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    // 后端在改密时清掉了 must_change_password，同步本地快照，路由守卫才会放行其它页面
    if (auth.user) auth.applyUser({ ...auth.user, must_change_password: false })
    flash('密码修改成功，其他设备的登录已失效')
  } catch (error) {
    passwordError.value = describeError(error)
  } finally {
    passwordSubmitting.value = false
  }
}

const TABS: { key: TabKey; label: string }[] = [
  { key: 'favorites', label: '我的收藏' },
  { key: 'history', label: '浏览历史' },
  { key: 'settings', label: '个性化设置' },
  { key: 'password', label: '修改密码' },
]
</script>

<template>
  <section class="profile">
    <header class="profile__head">
      <h1 class="profile__title">个人中心</h1>
    </header>

    <!-- 个人信息区（规范模块六（1）） -->
    <el-card class="profile__info" shadow="never">
      <el-avatar :size="56" class="profile__avatar">{{ avatarText }}</el-avatar>
      <el-descriptions :column="isNarrow ? 1 : 3" class="profile__fields">
        <el-descriptions-item label="姓名">{{ auth.displayName || '—' }}</el-descriptions-item>
        <el-descriptions-item label="部门">{{ department }}</el-descriptions-item>
        <el-descriptions-item label="账号创建时间">
          <span class="num">{{ createdAt }}</span>
        </el-descriptions-item>
      </el-descriptions>
    </el-card>

    <!-- Tab -->
    <el-tabs v-model="activeTab" class="tabs" aria-label="个人中心分区">
      <el-tab-pane v-for="tab in TABS" :key="tab.key" :name="tab.key">
        <template #label>
          <span>{{ tab.label }}</span>
          <el-badge
            v-if="tab.key === 'favorites' && favoritesTotal"
            :value="favoritesTotal"
            class="tabs__count"
          />
          <el-badge
            v-else-if="tab.key === 'history' && historyTotal"
            :value="historyTotal"
            class="tabs__count"
          />
        </template>
      </el-tab-pane>
    </el-tabs>

    <!-- 我的收藏 -->
    <div
      v-if="activeTab === 'favorites'"
      class="panel"
      :data-state="favoritesState"
      :aria-busy="favoritesLoading"
    >
      <p v-if="favoritesRefreshing" class="panel__status" role="status" aria-live="polite">
        正在刷新收藏列表…
      </p>
      <el-alert
        v-if="favoritesError && favoritesState !== 'forbidden'"
        :title="favoritesStale ? '更新失败，显示上次结果' : '收藏列表加载失败'"
        :description="favoritesError"
        type="error"
        show-icon
        :closable="false"
        class="profile__notify"
      />
      <el-button
        v-if="favoritesError && favoritesState !== 'forbidden'"
        class="retry-favorites"
        type="primary"
        plain
        @click="loadFavorites"
      >
        {{ favoritesStale ? '重新加载收藏' : '重试加载收藏' }}
      </el-button>
      <template v-if="favoritesState === 'forbidden'">
        <el-alert
          :title="favoritesError"
          :description="
            favoritesForbidden === 401 ? '请重新登录后重试。' : '请联系管理员开通收藏查看权限。'
          "
          type="error"
          show-icon
          :closable="false"
          class="profile__notify"
        />
        <el-button v-if="favoritesForbidden === 401" type="primary" @click="goLogin">
          重新登录
        </el-button>
      </template>
      <p
        v-if="favoritesForbidden && favoritesLoaded"
        class="panel__status"
        role="status"
        aria-live="polite"
      >
        权限已失效，以下为上次加载结果（只读），不可取消收藏或翻页。
      </p>
      <el-skeleton v-if="favoritesState === 'initialLoading'" :rows="3" animated />
      <p
        v-if="favoriteActionMessage"
        class="op-result"
        :class="`op-result--${favoriteActionTone}`"
        role="status"
        aria-live="polite"
      >
        {{ favoriteActionMessage }}
      </p>
      <div v-if="favorites.length && !favoritesForbidden" class="panel__toolbar">
        <el-checkbox :model-value="allSelected" @change="toggleSelectAll">
          全选当前页（本页 {{ favorites.length }} 条 / {{ favoritesTotalText }}，不会选择其它页）
        </el-checkbox>
        <template v-if="!confirmingBatchRemove">
          <el-button
            type="danger"
            :disabled="selectedIds.length === 0 || favoriteRemoving"
            @click="confirmingBatchRemove = true"
          >
            批量取消收藏（{{ selectedIds.length }}）
          </el-button>
        </template>
        <template v-else>
          <span class="confirm-text" role="alert">
            确认取消收藏选中的 {{ selectedIds.length }} 条？此操作可在详情页重新收藏。
          </span>
          <el-button type="danger" :loading="favoriteRemoving" @click="confirmBatchRemove">
            确认取消
          </el-button>
          <el-button :disabled="favoriteRemoving" @click="confirmingBatchRemove = false">
            取消
          </el-button>
        </template>
      </div>

      <div v-if="failedFavoriteOps.length && !favoritesForbidden" class="failed-ops" role="alert">
        <p class="failed-ops__title">
          以下 {{ failedFavoriteOps.length }} 条未能取消，可单独重试：
        </p>
        <ul class="failed-ops__list">
          <li v-for="op in failedFavoriteOps" :key="op.id" class="failed-ops__item">
            <span class="failed-ops__name">{{ op.title }}</span>
            <span class="failed-ops__reason">{{ op.reason }}</span>
            <el-button
              v-if="op.retryable !== false"
              link
              type="primary"
              :disabled="isFavoritePending(op.id)"
              @click="removeOne(op.id)"
            >
              重试
            </el-button>
          </li>
        </ul>
        <el-button
          v-if="retryableFavoriteFailures.length > 0"
          size="small"
          :disabled="favoriteRemoving"
          @click="retryFailedFavorites"
        >
          重试失败项（{{ retryableFavoriteFailures.length }}）
        </el-button>
      </div>

      <ul v-if="favorites.length" class="list">
        <li v-for="item in favorites" :key="item.article_id" class="list__item">
          <el-checkbox
            :model-value="selectedIds.includes(item.article_id)"
            :aria-label="`选择 ${item.title}`"
            :disabled="isFavoritePending(item.article_id) || Boolean(favoritesForbidden)"
            @change="toggleSelect(item.article_id)"
          />
          <RouterLink :to="{ name: 'article', params: { id: item.article_id } }" class="list__link">
            <el-tag size="small" effect="light">{{ categoryName(item.category ?? '') }}</el-tag>
            <span class="list__title">{{ item.title }}</span>
            <span class="list__meta">
              {{ item.source }} · 收藏于 {{ formatRelativeTime(item.favorited_at) }}
            </span>
          </RouterLink>
          <el-button
            link
            type="primary"
            :loading="isFavoritePending(item.article_id)"
            :disabled="isFavoritePending(item.article_id) || Boolean(favoritesForbidden)"
            :aria-label="`取消收藏 ${item.title}`"
            @click="removeOne(item.article_id)"
          >
            {{ isFavoritePending(item.article_id) ? '取消中…' : '取消收藏' }}
          </el-button>
        </li>
      </ul>

      <EmptyState
        v-else-if="favoritesState === 'empty'"
        variant="no-data"
        title="还没有收藏任何公告"
        description="在公告详情页点「收藏」即可加入这里。"
      />

      <AppPager
        v-if="favoritesTotal > 0 && !favoritesForbidden"
        :page="favoritesPage"
        :total-pages="favoritesBasePages"
        :page-size="favoritesPageSize"
        :page-size-options="PAGE_SIZE_OPTIONS"
        :total="favoritesTotal"
        :total-scope="favoritesTotalScope"
        :has-more="favoritesHasMore"
        @update:page="changeFavoritesPage"
        @update:page-size="changeFavoritesPageSize"
      />
    </div>

    <!-- 浏览历史 -->
    <div
      v-else-if="activeTab === 'history'"
      class="panel"
      :data-state="historyState"
      :aria-busy="historyLoading"
    >
      <p v-if="historyRefreshing" class="panel__status" role="status" aria-live="polite">
        正在刷新浏览历史…
      </p>
      <el-alert
        v-if="historyError && historyState !== 'forbidden'"
        :title="historyStale ? '更新失败，显示上次结果' : '浏览历史加载失败'"
        :description="historyError"
        type="error"
        show-icon
        :closable="false"
        class="profile__notify"
      />
      <el-button
        v-if="historyError && historyState !== 'forbidden'"
        class="retry-history"
        type="primary"
        plain
        @click="loadHistory"
      >
        {{ historyStale ? '重新加载历史' : '重试加载历史' }}
      </el-button>
      <template v-if="historyState === 'forbidden'">
        <el-alert
          :title="historyError"
          :description="
            historyForbidden === 401 ? '请重新登录后重试。' : '请联系管理员开通浏览历史查看权限。'
          "
          type="error"
          show-icon
          :closable="false"
          class="profile__notify"
        />
        <el-button v-if="historyForbidden === 401" type="primary" @click="goLogin">
          重新登录
        </el-button>
      </template>
      <p
        v-if="historyForbidden && historyLoaded"
        class="panel__status"
        role="status"
        aria-live="polite"
      >
        权限已失效，以下为上次加载结果（只读），不可清空历史或翻页。
      </p>
      <el-alert
        v-if="historyActionError"
        :title="historyActionError"
        type="error"
        show-icon
        :closable="false"
        class="profile__notify"
      />
      <el-skeleton v-if="historyState === 'initialLoading'" :rows="3" animated />
      <div v-if="history.length" class="panel__toolbar">
        <span class="panel__hint">{{ historyHintText }}（按时间倒序）</span>
        <template v-if="!historyForbidden">
          <template v-if="!confirmingClearHistory">
            <el-button type="danger" plain @click="confirmingClearHistory = true">
              清空历史
            </el-button>
          </template>
          <template v-else>
            <span class="confirm-text" role="alert">确认清空全部浏览历史？该操作不可撤销。</span>
            <el-button type="danger" :loading="historyClearing" @click="clearHistory">
              确认清空
            </el-button>
            <el-button :disabled="historyClearing" @click="confirmingClearHistory = false">
              取消
            </el-button>
          </template>
        </template>
      </div>

      <ul v-if="history.length" class="list">
        <li v-for="item in history" :key="item.article_id" class="list__item">
          <RouterLink :to="{ name: 'article', params: { id: item.article_id } }" class="list__link">
            <el-tag size="small" effect="light">{{ categoryName(item.category ?? '') }}</el-tag>
            <span class="list__title">{{ item.title }}</span>
            <span class="list__meta">
              {{ item.source }} · {{ formatRelativeTime(item.viewed_at) }}
            </span>
          </RouterLink>
        </li>
      </ul>

      <EmptyState
        v-else-if="historyState === 'empty'"
        variant="no-data"
        title="还没有浏览记录"
        description="浏览过的公告会自动记录在这里。"
      />

      <AppPager
        v-if="historyTotal > 0 && !historyForbidden"
        :page="historyPage"
        :total-pages="historyBasePages"
        :page-size="historyPageSize"
        :page-size-options="PAGE_SIZE_OPTIONS"
        :total="historyTotal"
        :total-scope="historyTotalScope"
        :has-more="historyHasMore"
        @update:page="changeHistoryPage"
        @update:page-size="changeHistoryPageSize"
      />
    </div>

    <!-- 个性化设置 -->
    <div v-else-if="activeTab === 'settings'" class="panel">
      <el-alert
        v-if="preferencesError"
        :title="preferencesError"
        type="error"
        show-icon
        :closable="false"
        class="profile__notify"
      />
      <el-button
        v-if="preferencesError"
        class="retry-preferences"
        type="primary"
        plain
        @click="loadPreferences"
      >
        重试读取设置
      </el-button>
      <p v-if="industriesError" class="settings__hint" role="alert">
        {{ industriesError }}
        <el-button link type="primary" class="retry-industries" @click="loadIndustries">
          重试
        </el-button>
      </p>
      <el-skeleton v-if="preferencesLoading" :rows="3" animated />
      <template v-else-if="preferencesLoaded">
        <el-card shadow="never" class="settings__group">
          <template #header><span class="settings__legend">关注领域</span></template>
          <el-checkbox-group
            v-model="preferences.fields"
            class="settings__checks"
            @change="markPreferencesDirty"
          >
            <el-checkbox v-for="item in industryOptions" :key="item.id" :value="item.id">
              {{ item.name }}
            </el-checkbox>
          </el-checkbox-group>
          <p v-if="!industriesError && !industryOptions.length" class="settings__hint">
            暂无可选行业
          </p>
        </el-card>

        <el-card shadow="never" class="settings__group">
          <template #header><span class="settings__legend">消息推送</span></template>
          <el-form label-width="120px">
            <el-form-item label="消息推送">
              <el-switch
                v-model="preferences.notifyEnabled"
                active-text="已开启"
                inactive-text="已关闭"
                @change="markPreferencesDirty"
              />
            </el-form-item>
            <el-form-item label="推送时间偏好">
              <el-time-picker
                v-model="preferences.notifyTime"
                format="HH:mm"
                value-format="HH:mm"
                placeholder="选择时间"
                @change="markPreferencesDirty"
              />
            </el-form-item>
          </el-form>
        </el-card>

        <el-button
          type="primary"
          :loading="preferencesSaving"
          :disabled="preferencesSaving || !preferencesLoaded"
          @click="savePreferences"
        >
          {{ preferencesSaving ? '保存中…' : '保存设置' }}
        </el-button>
      </template>
    </div>

    <!-- 修改密码 -->
    <div v-else class="panel">
      <el-form label-width="100px" class="form" @submit.prevent>
        <el-form-item label="原密码">
          <el-input
            v-model="oldPassword"
            type="password"
            show-password
            autocomplete="current-password"
          />
        </el-form-item>

        <el-form-item label="新密码">
          <el-input
            v-model="newPassword"
            type="password"
            show-password
            autocomplete="new-password"
          />
        </el-form-item>

        <ul class="rules">
          <li
            v-for="rule in passwordCheckList"
            :key="rule.label"
            class="rules__item"
            :class="{ 'rules__item--ok': rule.ok }"
          >
            {{ rule.ok ? '✓' : '·' }} {{ rule.label }}
          </li>
        </ul>

        <el-form-item label="确认新密码">
          <el-input
            v-model="confirmPassword"
            type="password"
            show-password
            autocomplete="new-password"
          />
        </el-form-item>

        <el-alert
          v-if="passwordError"
          :title="passwordError"
          type="error"
          show-icon
          :closable="false"
          class="form__error"
        />

        <el-button type="primary" :loading="passwordSubmitting" @click="submitPassword">
          {{ passwordSubmitting ? '提交中…' : '提交修改' }}
        </el-button>
      </el-form>
    </div>
  </section>
</template>

<style scoped>
.profile {
  max-width: var(--layout-max-width);
  margin: 0 auto;
}

.profile__title {
  margin: 0 0 var(--space-4);
  font-size: var(--font-size-h2);
}

.card {
  padding: var(--space-4);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-card);
  background: var(--color-bg);
}

.profile__info {
  display: flex;
  align-items: center;
  gap: var(--space-4);
}

.profile__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: var(--radius-pill);
  background: var(--color-primary);
  color: var(--color-text-inverse);
  font-size: var(--font-size-h3);
  font-weight: var(--font-weight-bold);
  flex-shrink: 0;
}

.profile__fields {
  margin: 0;
}

.profile__fields :deep(.el-descriptions__label) {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.profile__field dt {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  margin-bottom: var(--space-1);
}

.profile__field dd {
  margin: 0;
  color: var(--color-text);
  font-size: var(--font-size-body);
}

.tabs {
  display: flex;
  gap: var(--space-1);
  margin: var(--space-4) 0;
  border-bottom: 1px solid var(--color-split);
}

.tabs__item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-4);
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--color-text-secondary);
  font-family: inherit;
  font-size: var(--font-size-body);
  cursor: pointer;
  transition:
    color var(--duration-base) var(--ease-out),
    border-color var(--duration-base) var(--ease-out);
}

.tabs__item:hover {
  color: var(--color-primary-hover);
}

.tabs__item:active {
  color: var(--color-primary-active);
}

.tabs__item--active {
  color: var(--color-primary);
  border-bottom-color: var(--color-primary);
  font-weight: var(--font-weight-medium);
}

.tabs__count {
  padding: 0 var(--space-1);
  border-radius: var(--radius-pill);
  background: var(--color-primary-bg);
  color: var(--color-primary);
  font-size: var(--font-size-xs);
}

.profile__notify {
  margin: 0 0 var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-base);
  background: var(--color-success-bg);
  color: var(--color-success);
  font-size: var(--font-size-sm);
}

.profile__notify--error {
  background: var(--color-error-bg);
  color: var(--color-error);
}

.panel {
  display: grid;
  gap: var(--space-3);
}

.panel__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}

.panel__toolbar :deep(.el-checkbox) {
  height: auto;
  align-items: flex-start;
  white-space: normal;
}

.panel__toolbar :deep(.el-checkbox__label) {
  white-space: normal;
  line-height: 1.5;
}

.panel__hint {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.check {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  cursor: pointer;
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: var(--space-2);
}

.list__item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-card);
  background: var(--color-bg);
  transition: border-color var(--duration-base) var(--ease-out);
}

.list__item:hover {
  border-color: var(--color-primary-hover);
}

.list__link {
  display: grid;
  gap: var(--space-1);
  flex: 1;
  min-width: 0;
  color: inherit;
  text-decoration: none;
}

.list__tag {
  justify-self: start;
  padding: 1px var(--space-2);
  border-radius: var(--radius-tag);
  background: var(--color-primary-bg);
  color: var(--color-primary);
  font-size: var(--font-size-xs);
}

.list__title {
  color: var(--color-text);
  font-size: var(--font-size-body);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.list__meta {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.btn {
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: inherit;
  font-size: var(--font-size-sm);
  cursor: pointer;
  transition:
    color var(--duration-base) var(--ease-out),
    border-color var(--duration-base) var(--ease-out),
    background var(--duration-base) var(--ease-out);
}

.btn:hover:not(:disabled) {
  color: var(--color-primary-hover);
  border-color: var(--color-primary-hover);
}

.btn:active:not(:disabled) {
  color: var(--color-primary-active);
  border-color: var(--color-primary-active);
}

.btn:disabled {
  color: var(--color-text-disabled);
  border-color: var(--color-split);
  cursor: not-allowed;
}

.btn--primary {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--color-text-inverse);
}

.btn--primary:hover:not(:disabled) {
  background: var(--color-primary-hover);
  border-color: var(--color-primary-hover);
  color: var(--color-text-inverse);
}

.btn--danger {
  color: var(--color-error);
  border-color: rgb(255, 77, 79, 0.45);
}

.btn--danger:hover:not(:disabled) {
  color: var(--color-error);
  border-color: var(--color-error);
  background: var(--color-error-bg);
}

.btn--danger:disabled {
  color: var(--color-text-disabled);
  border-color: var(--color-split);
  background: transparent;
}

.btn--text {
  border-color: transparent;
  color: var(--color-primary);
}

.settings__group {
  margin: 0;
  padding: var(--space-4);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-card);
  background: var(--color-bg);
}

.settings__legend {
  padding: 0 var(--space-1);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.settings__checks {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.settings__hint {
  margin: var(--space-2) 0 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.settings__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-top: var(--space-3);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.switch {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
  cursor: pointer;
}

.input {
  height: 32px;
  padding: 0 var(--space-3);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-base);
  background: var(--color-bg);
  color: var(--color-text);
  font-family: inherit;
  font-size: var(--font-size-sm);
  outline: none;
  transition: border-color var(--duration-base) var(--ease-out);
}

.input:hover {
  border-color: var(--color-primary-hover);
}

.input:focus {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 2px rgb(24, 144, 255, 0.2);
}

.form {
  display: grid;
  gap: var(--space-3);
  max-width: 420px;
  padding: var(--space-4);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-card);
  background: var(--color-bg);
}

.form__row {
  display: grid;
  gap: var(--space-1);
}

.form__label {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.form__error {
  margin: 0;
  color: var(--color-error);
  font-size: var(--font-size-xs);
}

.rules {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-xs);
  color: var(--color-text-muted);
}

.rules__item--ok {
  color: var(--color-success);
}

.panel__status {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.confirm-text {
  color: var(--color-error);
  font-size: var(--font-size-sm);
  font-weight: var(--font-weight-medium);
}

.op-result {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-base);
  font-size: var(--font-size-sm);
}

.op-result--success {
  background: var(--color-success-bg);
  color: var(--color-success);
}

.op-result--warning {
  background: var(--color-warning-bg);
  color: var(--color-warning);
}

.op-result--error {
  background: var(--color-error-bg);
  color: var(--color-error);
}

.failed-ops {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--color-error);
  border-radius: var(--radius-card);
  background: var(--color-error-bg);
  color: var(--color-error);
  font-size: var(--font-size-sm);
}

.failed-ops__title {
  margin: 0;
  font-weight: var(--font-weight-medium);
}

.failed-ops__list {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding: 0;
  list-style: none;
}

.failed-ops__item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.failed-ops__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.failed-ops__reason {
  color: var(--color-text-secondary);
  font-size: var(--font-size-xs);
}

@media (max-width: 768px) {
  .profile {
    padding: var(--space-3);
  }

  .profile__info {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-3);
  }

  .profile__fields {
    width: 100%;
  }

  .profile__fields :deep(.el-descriptions__table) {
    width: 100%;
    table-layout: fixed;
  }

  .profile__fields :deep(.el-descriptions__label) {
    display: inline-block;
    width: 92px;
    white-space: normal;
  }

  .list__item {
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .panel__toolbar {
    align-items: flex-start;
  }

  .panel__toolbar .confirm-text {
    flex: 1 1 100%;
  }

  .form {
    max-width: 100%;
  }

  .profile :deep(.el-form-item) {
    display: block;
  }

  .profile :deep(.el-form-item__label) {
    display: block;
    width: auto !important;
    padding: 0 0 4px;
    text-align: left;
  }
}

@media (max-width: 480px) {
  .profile {
    padding: var(--space-2);
  }

  .panel__toolbar {
    flex-direction: column;
    align-items: stretch;
  }

  .panel__toolbar :deep(.el-button),
  .list__item :deep(.el-button) {
    width: 100%;
    margin-left: 0;
  }

  .panel__toolbar :deep(.el-checkbox) {
    width: 100%;
  }

  .profile__fields :deep(.el-descriptions__label) {
    width: 82px;
  }
}
</style>
