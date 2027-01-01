<script setup lang="ts">
/**
 * 首页。
 * 对照规范 2.2.1（二）模块二：
 * （1）顶部导航：Logo / 当前时间 / 头像下拉 —— 见 components/AppNav.vue
 * （2）3 个数据概览卡片：今日新增公告数、近 7 天高价值公告、待办申报事项，每 5 分钟自动刷新
 * （3）快捷入口：分类浏览、关键词检索、申报清单生成、个人中心
 * （4）Top10 个性化推荐：登录按关注领域/收藏/浏览记录画像，匿名按内容质量与新鲜度
 * （5）消息通知铃铛 —— 见 components/AppNav.vue
 * （6）侧边栏折叠/展开 —— 见 components/AppNav.vue
 * （7）全局搜索框 —— 见 components/AppNav.vue
 *
 * WP7 区块状态：公告列表 / 分类分布 / 推荐 / 待办四个数据块各自维护
 * initialLoading / refreshing / loaded / empty / partial / error 状态与独立重试；
 * 公告块先到达即可用，慢区块只显示局部骨架。刷新失败时保留已加载数据并提示
 * 「更新失败，显示上次结果」，不把网络错误渲染成空列表。
 */
import { computed, markRaw, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Document, FolderOpened, Search, User } from '@element-plus/icons-vue'
import { categoryStats, listCategories } from '@/api/category'
import { listArticles, type ArticleListItem } from '@/api/articles'
import {
  listRecommendations,
  listTodos,
  type RecommendationItem,
  type TodoItem,
} from '@/api/dashboard'
import { HttpError, isCanceledError, recoveryActionText } from '@/api/http'
import {
  forbiddenHint,
  forbiddenMessage,
  forbiddenStatusOf,
  type PageState,
} from '@/utils/pageState'
import { categoryName } from '@/constants/categories'
import EmptyState from '@/components/EmptyState.vue'
import ScoreBadge from '@/components/ScoreBadge.vue'
import SkeletonList from '@/components/SkeletonList.vue'
import { displayPublishedAt, formatRelativeTime } from '@/utils/format'
import { isYmd } from '@/utils/dateRange'
import { isHighValue, resolveValueScore } from '@/utils/relevance'
import { retryAfterDelayMs, RETRY_AFTER_MAX_MS } from '@/utils/retryAfter'
import { safeErrorText } from '@/utils/safeMessage'

const router = useRouter()

/** Top10 推荐（后端按画像/内容质量打分后排序） */
const recommendations = ref<RecommendationItem[]>([])
/** 推荐是否为登录用户个性化结果 */
const personalized = ref(false)
/** 首页待办：尚未到期的项目申报截止项（只展示最近 5 项） */
const todos = ref<TodoItem[]>([])
/** 待办总数（与卡片口径一致，不受列表 limit 影响） */
const todoTotal = ref(0)
/** 概览卡片用的原始数据 */
const latest = ref<ArticleListItem[]>([])
const totalArticles = ref(0)
const categoryCounts = ref<{ id: string; name: string; count: number }[]>([])

/** 最近一次成功刷新时间，页面上展示，让人知道数据新不新 */
const refreshedAt = ref('')

type BlockKey = 'articles' | 'distribution' | 'recommendations' | 'todos'
interface BlockState {
  loading: boolean
  loaded: boolean
  refreshing: boolean
  error: string
  stale: boolean
  /** 结构化权限态：401/403 来自 HttpError.status，不靠文案推断 */
  forbidden: 401 | 403 | 0
}
function emptyBlock(): BlockState {
  return { loading: false, loaded: false, refreshing: false, error: '', stale: false, forbidden: 0 }
}
const articlesBlock = reactive<BlockState>(emptyBlock())
const distributionBlock = reactive<BlockState>(emptyBlock())
const recommendationsBlock = reactive<BlockState>(emptyBlock())
const todosBlock = reactive<BlockState>(emptyBlock())
const blocks: Record<BlockKey, BlockState> = {
  articles: articlesBlock,
  distribution: distributionBlock,
  recommendations: recommendationsBlock,
  todos: todosBlock,
}
const controllers: Record<BlockKey, AbortController | null> = {
  articles: null,
  distribution: null,
  recommendations: null,
  todos: null,
}
const seqs: Record<BlockKey, number> = {
  articles: 0,
  distribution: 0,
  recommendations: 0,
  todos: 0,
}
const inFlight: Record<BlockKey, boolean> = {
  articles: false,
  distribution: false,
  recommendations: false,
  todos: false,
}

/** 每 5 分钟自动刷新（规范模块二（2）） */
const REFRESH_INTERVAL_MS = 5 * 60 * 1000
let refreshTimer: ReturnType<typeof setTimeout> | null = null
/** 服务端 Retry-After 门槛：到点前不自动轮询，也拒绝人工强刷 */
let retryNotBefore = 0
let refreshDisposed = false

function blockState(block: BlockState, hasData = true): PageState {
  if (block.forbidden) return 'forbidden'
  if (block.loading && !block.loaded) return 'initialLoading'
  if (block.refreshing) return 'refreshing'
  if (block.stale) return 'partial'
  if (block.error && !block.loaded) return 'error'
  if (block.loaded && !hasData) return 'empty'
  if (block.loaded) return 'loaded'
  return 'initialLoading'
}
const articlesState = computed(() => blockState(articlesBlock))
const distributionState = computed(() =>
  blockState(distributionBlock, categoryCounts.value.length > 0),
)
const recommendationsState = computed(() =>
  blockState(recommendationsBlock, recommendations.value.length > 0),
)
const todosState = computed(() => blockState(todosBlock, todos.value.length > 0))

function describeBlockError(error: unknown): string {
  const fallback = error instanceof HttpError ? recoveryActionText(error) : '加载失败，请稍后重试'
  return safeErrorText(error, fallback)
}

/** 遇 429/503 Retry-After：按服务端等待时间重排下一次自动刷新（有界，不固定 5 分钟硬轮询） */
function noteRetryAfter(error: unknown): void {
  const wait = retryAfterDelayMs(error)
  if (wait === null) return
  const until = Date.now() + wait
  if (until > retryNotBefore) retryNotBefore = until
  rescheduleRefresh(wait)
}

function rescheduleRefresh(delayMs?: number): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  if (refreshDisposed) return
  const serverWait = retryNotBefore - Date.now()
  const rawDelay = delayMs ?? (serverWait > 0 ? serverWait : REFRESH_INTERVAL_MS)
  const bounded = Math.max(1000, Math.min(rawDelay, RETRY_AFTER_MAX_MS))
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    if (refreshDisposed) return
    // 页面隐藏期间不后台刷新；回到前台由 visibilitychange 统一补拉并重新计时
    if (document.visibilityState === 'hidden') return
    runAutoRefresh()
  }, bounded)
}

/** 到点自动刷新：遵守 Retry-After 等待门槛，刷新后重新排下一次 */
function runAutoRefresh(): void {
  if (refreshDisposed) return
  if (Date.now() < retryNotBefore) {
    rescheduleRefresh()
    return
  }
  retryNotBefore = 0
  loadAll()
  rescheduleRefresh()
}

/** 页面隐藏时暂停定时刷新；回到前台立即补拉一次并重新计时 */
function onVisibilityChange(): void {
  if (refreshDisposed) return
  if (document.visibilityState === 'hidden') {
    if (refreshTimer !== null) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
    return
  }
  runAutoRefresh()
}

function blockedMessage(status: 401 | 403): string {
  return forbiddenMessage(status, '首页数据')
}

function startBlock(
  key: BlockKey,
  force: boolean,
): { seq: number; controller: AbortController } | null {
  // 服务端 Retry-After 等待门槛对自动刷新、总刷新与各区块直接重试一律生效
  if (Date.now() < retryNotBefore) return null
  if (inFlight[key] && !force) return null
  if (force) controllers[key]?.abort()
  const block = blocks[key]
  const controller = new AbortController()
  controllers[key] = controller
  const seq = ++seqs[key]
  inFlight[key] = true
  block.loading = true
  block.refreshing = block.loaded
  block.error = ''
  block.forbidden = 0
  return { seq, controller }
}

function markRefreshed(): void {
  refreshedAt.value = new Date().toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
  })
}

function finishBlock(
  key: BlockKey,
  seq: number,
  controller: AbortController,
  errorMessage: string,
  forbidden: 401 | 403 | 0 = 0,
): void {
  if (seq !== seqs[key]) return
  const block = blocks[key]
  if (errorMessage) {
    block.error = errorMessage
    block.stale = block.loaded
    block.forbidden = forbidden
  } else {
    block.error = ''
    block.stale = false
    block.forbidden = 0
    block.loaded = true
    markRefreshed()
  }
  block.loading = false
  block.refreshing = false
  inFlight[key] = false
  if (controllers[key] === controller) controllers[key] = null
}

async function loadArticles(force = false): Promise<void> {
  const started = startBlock('articles', force)
  if (!started) return
  const { seq, controller } = started
  const signal = controller.signal
  try {
    const page = await listArticles({ limit: 100, offset: 0, signal })
    if (seq !== seqs.articles || signal.aborted) return
    latest.value = page.items
    totalArticles.value = page.total
    finishBlock('articles', seq, controller, '')
  } catch (error) {
    if (seq !== seqs.articles || signal.aborted || isCanceledError(error)) return
    noteRetryAfter(error)
    const status = forbiddenStatusOf(error)
    finishBlock(
      'articles',
      seq,
      controller,
      status ? blockedMessage(status) : describeBlockError(error),
      status,
    )
  }
}

async function loadDistribution(force = false): Promise<void> {
  const started = startBlock('distribution', force)
  if (!started) return
  const { seq, controller } = started
  const signal = controller.signal
  const [statsResult, categoriesResult] = await Promise.allSettled([
    categoryStats({ signal }),
    listCategories({ signal }),
  ])
  if (seq !== seqs.distribution || signal.aborted) return
  if (statsResult.status === 'fulfilled' && categoriesResult.status === 'fulfilled') {
    const categories = categoriesResult.value
    const nameById = new Map(categories.map((item) => [item.id, item.name]))
    categoryCounts.value = statsResult.value
      .map((item) => ({
        id: item.category,
        name: nameById.get(item.category) ?? categoryName(item.category),
        count: item.count,
      }))
      .sort((a, b) => b.count - a.count)
    finishBlock('distribution', seq, controller, '')
    return
  }
  const rejectedReasons: unknown[] = []
  if (statsResult.status === 'rejected') rejectedReasons.push(statsResult.reason)
  if (categoriesResult.status === 'rejected') rejectedReasons.push(categoriesResult.reason)
  // 两个子请求可能分别带 Retry-After：先全部记录等待门槛，再单独挑展示用的错误
  for (const reason of rejectedReasons) noteRetryAfter(reason)
  const rejected = rejectedReasons.find((reason) => !isCanceledError(reason)) ?? rejectedReasons[0]
  if (rejected === undefined || isCanceledError(rejected)) return
  const status = forbiddenStatusOf(rejected)
  finishBlock(
    'distribution',
    seq,
    controller,
    status ? blockedMessage(status) : describeBlockError(rejected),
    status,
  )
}

async function loadRecommendations(force = false): Promise<void> {
  const started = startBlock('recommendations', force)
  if (!started) return
  const { seq, controller } = started
  const signal = controller.signal
  try {
    const result = await listRecommendations(10, { signal })
    if (seq !== seqs.recommendations || signal.aborted) return
    recommendations.value = result.items
    personalized.value = result.personalized
    finishBlock('recommendations', seq, controller, '')
  } catch (error) {
    if (seq !== seqs.recommendations || signal.aborted || isCanceledError(error)) return
    noteRetryAfter(error)
    const status = forbiddenStatusOf(error)
    finishBlock(
      'recommendations',
      seq,
      controller,
      status ? blockedMessage(status) : describeBlockError(error),
      status,
    )
  }
}

async function loadTodos(force = false): Promise<void> {
  const started = startBlock('todos', force)
  if (!started) return
  const { seq, controller } = started
  const signal = controller.signal
  try {
    const result = await listTodos(5, { signal })
    if (seq !== seqs.todos || signal.aborted) return
    todos.value = result.items
    todoTotal.value = result.total
    finishBlock('todos', seq, controller, '')
  } catch (error) {
    if (seq !== seqs.todos || signal.aborted || isCanceledError(error)) return
    noteRetryAfter(error)
    const status = forbiddenStatusOf(error)
    finishBlock(
      'todos',
      seq,
      controller,
      status ? blockedMessage(status) : describeBlockError(error),
      status,
    )
  }
}

/** 四块并行加载；自动刷新时每块各自单飞，不重叠；人工刷新 force=true 中止旧请求取最新 */
function loadAll(force = false): void {
  void loadArticles(force)
  void loadDistribution(force)
  void loadRecommendations(force)
  void loadTodos(force)
}

function refreshAll(): void {
  // 服务端要求等待期间不人工强刷（按钮仍可见，但不会发出新请求）
  if (Date.now() < retryNotBefore) return
  loadAll(true)
}

onMounted(() => {
  loadAll()
  if (document.visibilityState !== 'hidden') rescheduleRefresh()
  document.addEventListener('visibilitychange', onVisibilityChange)
})

onBeforeUnmount(() => {
  refreshDisposed = true
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer)
    refreshTimer = null
  }
  for (const key of Object.keys(blocks) as BlockKey[]) {
    seqs[key] += 1
    controllers[key]?.abort()
    controllers[key] = null
    inFlight[key] = false
    blocks[key].loading = false
    blocks[key].refreshing = false
  }
})

// ── 汇总状态 ───────────────────────────────────────────
const failedParts = computed(() => {
  const parts: string[] = []
  if (articlesBlock.error && !articlesBlock.loaded && !articlesBlock.forbidden)
    parts.push('公告列表')
  if (recommendationsBlock.error && !recommendationsBlock.loaded && !recommendationsBlock.forbidden)
    parts.push('推荐')
  if (todosBlock.error && !todosBlock.loaded && !todosBlock.forbidden) parts.push('待办')
  if (distributionBlock.error && !distributionBlock.loaded && !distributionBlock.forbidden)
    parts.push('分类分布')
  return parts
})
const error = computed(() =>
  failedParts.value.length ? `部分数据加载失败：${failedParts.value.join('、')}` : '',
)
const forbiddenParts = computed(() => {
  const parts: string[] = []
  if (articlesBlock.forbidden) parts.push('公告列表')
  if (recommendationsBlock.forbidden) parts.push('推荐')
  if (todosBlock.forbidden) parts.push('待办')
  if (distributionBlock.forbidden) parts.push('分类分布')
  return parts
})
const forbiddenStatus = computed<401 | 403 | 0>(() => {
  const statuses = Object.values(blocks).map((block) => block.forbidden)
  if (statuses.includes(401)) return 401
  if (statuses.includes(403)) return 403
  return 0
})
const homeState = computed<PageState>(() => {
  const list = Object.values(blocks)
  if (list.some((block) => block.forbidden)) return 'forbidden'
  if (list.some((block) => block.loading && !block.loaded)) return 'initialLoading'
  if (list.some((block) => block.refreshing)) return 'refreshing'
  if (list.some((block) => block.stale)) return 'partial'
  if (list.some((block) => block.error && !block.loaded)) return 'error'
  if (list.every((block) => block.loaded)) {
    const hasAnyData =
      latest.value.length > 0 ||
      recommendations.value.length > 0 ||
      todos.value.length > 0 ||
      categoryCounts.value.length > 0
    return hasAnyData ? 'loaded' : 'empty'
  }
  return 'initialLoading'
})
const anyRefreshing = computed(() => Object.values(blocks).some((block) => block.refreshing))

function goLogin(): void {
  void router
    .push({ path: '/login', query: { redirect: router.currentRoute.value.fullPath } })
    .catch(() => undefined)
}

// ── 概览卡片 ───────────────────────────────────────────
/** 本地时区的 YYYY-MM-DD；不能用 toISOString()，东八区 00:00–08:00 会算成前一天 */
function localDateString(date: Date): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

const todayCount = computed(() => {
  // published_at 是站点本地墙钟，与展示日期一样按字符串前缀比较，避免跨时区偏移
  const today = localDateString(new Date())
  return latest.value.filter((item) => (item.published_at ?? '').slice(0, 10) === today).length
})

/**
 * 近 7 天（含今天）的本地日期窗口。
 * published_at 是站点墙钟，只取日期前缀比较；不要用 new Date(value) 解析，
 * 否则浏览器时区与站点时区不一致时，午夜前后会差一天。
 */
function isWithinLastDays(value: string | null, days: number): boolean {
  const day = (value ?? '').slice(0, 10)
  if (!isYmd(day)) return false
  const now = new Date()
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1))
  return day >= localDateString(start) && day <= localDateString(now)
}

/** 规划书卡片口径：近 7 天高价值公告数（优先 value_band=high，缺失回退显示分 ≥80；最新 100 篇范围内滚动统计） */
const highValueCount = computed(
  () =>
    latest.value.filter((item) => isWithinLastDays(item.published_at, 7) && isHighValue(item))
      .length,
)

/** 待办申报事项：项目申报类里已提取到截止时间、且截止时间在未来的条数 */
const pendingCount = computed(() => todoTotal.value)

const cards = computed(() => [
  {
    key: 'today',
    label: '今日新增公告',
    value: todayCount.value,
    unit: '篇',
    hint: '按最新 100 篇的发布时间统计',
    to: { name: 'category' },
  },
  {
    key: 'high',
    label: '近 7 天高价值公告',
    value: highValueCount.value,
    unit: '篇',
    hint: '高价值公告（最新 100 篇、近 7 天）',
    to: { name: 'category' },
  },
  {
    key: 'pending',
    label: '待办申报事项',
    value: pendingCount.value,
    unit: '项',
    hint: '项目申报公告中尚未到期的截止时间（展示最近 5 项）',
    to: { name: 'category', query: { cat: 'project_application' } },
  },
])

type Card = (typeof cards.value)[number]
function cardBlock(card: Card): BlockState {
  return card.key === 'pending' ? todosBlock : articlesBlock
}
function cardInitialLoading(card: Card): boolean {
  const block = cardBlock(card)
  return block.loading && !block.loaded && !block.forbidden
}
/** 加载中显示局部骨架，失败且无旧数据时显示「—」，不把错误显示成 0 */
function cardValue(card: Card): number | null {
  const block = cardBlock(card)
  if (block.loading && !block.loaded) return null
  if ((block.error || block.forbidden) && !block.loaded) return null
  if (!block.loaded) return null
  return card.value
}

const quickLinks = [
  {
    label: '分类浏览',
    desc: '按 6 大类查看全部公告',
    to: { name: 'category' },
    icon: markRaw(FolderOpened),
  },
  {
    label: '关键词检索',
    desc: '输入关键词检索公告',
    to: { name: 'search' },
    icon: markRaw(Search),
  },
  {
    label: '申报清单生成',
    desc: '查看项目申报公告并生成准备清单',
    to: { name: 'category', query: { cat: 'project_application' } },
    icon: markRaw(Document),
  },
  {
    label: '个人中心',
    desc: '收藏、历史与个性化设置',
    to: { name: 'profile' },
    icon: markRaw(User),
  },
]

function openArticle(id: string): void {
  router.push({ name: 'article', params: { id } })
}
</script>
<template>
  <section class="home" :data-state="homeState">
    <header class="home__head">
      <div>
        <h1 class="home__title">首页</h1>
        <p class="home__subtitle">
          政策情报与项目申报信息总览
          <template v-if="refreshedAt">
            ·<span class="home__refresh">数据更新于 {{ refreshedAt }}，每 5 分钟自动刷新</span>
          </template>
        </p>
      </div>
      <el-button class="home__refresh-btn" :aria-busy="anyRefreshing" @click="refreshAll">
        {{ anyRefreshing ? '刷新中…' : '刷新数据' }}
      </el-button>
    </header>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <el-alert
      v-if="forbiddenParts.length"
      :title="
        forbiddenStatus === 401 ? '登录状态已失效，请重新登录' : '当前账号无权访问部分首页数据'
      "
      :description="`${forbiddenParts.join('、')}：${forbiddenHint(forbiddenStatus)}`"
      type="error"
      show-icon
      :closable="false"
    />
    <el-button v-if="forbiddenStatus === 401" type="primary" @click="goLogin">重新登录</el-button>

    <!-- 数据概览卡片（规范模块二（2））：公告块与待办块各自独立加载/失败/占位 -->
    <ul class="cards" :data-state="articlesState">
      <li v-for="card in cards" :key="card.key" class="cards__item">
        <RouterLink :to="card.to" class="cards__link">
          <el-card shadow="hover" class="cards__card">
            <span class="cards__label">{{ card.label }}</span>
            <span class="cards__value">
              <SkeletonList
                v-if="cardInitialLoading(card)"
                :rows="1"
                class="cards__skeleton"
                :with-badge="false"
              />
              <template v-else-if="cardValue(card) === null">
                <span class="cards__placeholder" aria-label="加载失败">—</span>
              </template>
              <template v-else>
                <el-statistic :value="cardValue(card) ?? 0" />
              </template>
              <small class="cards__unit">{{ card.unit }}</small>
            </span>
            <span class="cards__hint">{{ card.hint }}</span>
          </el-card>
        </RouterLink>
      </li>
    </ul>
    <div
      v-if="articlesBlock.error && !articlesBlock.loaded && !articlesBlock.forbidden"
      class="block-error"
      role="alert"
    >
      <p class="block-error__text">公告列表加载失败：{{ articlesBlock.error }}</p>
      <el-button type="primary" size="small" @click="loadArticles(true)">重试公告</el-button>
    </div>
    <div v-if="articlesBlock.stale && !articlesBlock.forbidden" class="block-stale-row">
      <p class="block-stale" role="status" aria-live="polite">更新失败，显示上次结果</p>
      <el-button size="small" @click="loadArticles(true)">重试公告</el-button>
    </div>

    <!-- 待办明细：解释第三张统计卡的数字来自哪里 -->
    <section
      v-if="
        (todosBlock.loading && !todosBlock.loaded) ||
        (todosBlock.error && !todosBlock.loaded) ||
        todos.length ||
        todosBlock.stale
      "
      class="todo"
      :data-state="todosState"
    >
      <h2 class="todo__title">近期申报截止</h2>
      <p
        v-if="todosBlock.loading && !todosBlock.loaded"
        class="todo__loading"
        role="status"
        aria-live="polite"
      >
        正在加载待办申报…
      </p>
      <div v-if="todosBlock.stale && !todosBlock.forbidden" class="block-stale-row">
        <p class="block-stale" role="status" aria-live="polite">更新失败，显示上次结果</p>
        <el-button size="small" @click="loadTodos(true)">重试待办</el-button>
      </div>
      <SkeletonList v-if="todosBlock.loading && !todosBlock.loaded" :rows="2" />
      <EmptyState
        v-else-if="todosBlock.error && !todosBlock.loaded"
        variant="error"
        :title="todosBlock.forbidden ? '无权限查看待办' : '待办申报加载失败'"
        :description="todosBlock.forbidden ? forbiddenHint(todosBlock.forbidden) : todosBlock.error"
      >
        <template v-if="!todosBlock.forbidden" #action>
          <el-button type="primary" @click="loadTodos(true)">重试</el-button>
        </template>
      </EmptyState>
      <el-card v-else-if="todos.length" shadow="never">
        <ul class="todo__list">
          <li v-for="item in todos" :key="item.article_id" class="todo__item">
            <RouterLink
              :to="{ name: 'article', params: { id: item.article_id } }"
              class="todo__link"
            >
              <span class="todo__name">{{ item.title }}</span>
              <span class="todo__meta">
                <span class="todo__date num">{{ item.deadline }}</span>
                <el-tag
                  size="small"
                  :type="item.days_left <= 3 ? 'warning' : 'success'"
                  effect="light"
                >
                  {{ item.days_left === 0 ? '今天截止' : `剩 ${item.days_left} 天` }}
                </el-tag>
              </span>
            </RouterLink>
          </li>
        </ul>
      </el-card>
    </section>

    <!-- 快捷入口（规范模块二（3）） -->
    <ul class="quick">
      <li v-for="link in quickLinks" :key="link.label" class="quick__item">
        <RouterLink :to="link.to" class="quick__link">
          <el-icon class="quick__icon"><component :is="link.icon" /></el-icon>
          <span class="quick__text">
            <span class="quick__label">{{ link.label }}</span>
            <span class="quick__desc">{{ link.desc }}</span>
          </span>
        </RouterLink>
      </li>
    </ul>

    <!-- Top10 推荐（规范模块二（4）） -->
    <section class="rec" :data-state="recommendationsState">
      <header class="rec__head">
        <h2 class="rec__title">个性化推荐 · Top10</h2>
        <p class="rec__hint">
          {{ personalized ? '按你的关注领域、收藏与浏览记录排序' : '按内容质量与新鲜度排序' }}
          <template v-if="recommendations.length">（共 {{ recommendations.length }} 条）</template>
        </p>
      </header>

      <div
        v-if="recommendationsBlock.stale && !recommendationsBlock.forbidden"
        class="block-stale-row"
      >
        <p class="block-stale" role="status" aria-live="polite">更新失败，显示上次结果</p>
        <el-button size="small" @click="loadRecommendations(true)">重试推荐</el-button>
      </div>
      <p
        v-if="recommendationsBlock.refreshing"
        class="block-refreshing"
        role="status"
        aria-live="polite"
      >
        正在刷新推荐…
      </p>

      <SkeletonList v-if="recommendationsBlock.loading && !recommendationsBlock.loaded" :rows="5" />

      <EmptyState
        v-else-if="recommendationsBlock.error && !recommendationsBlock.loaded"
        variant="error"
        :title="recommendationsBlock.forbidden ? '无权限查看推荐' : '推荐内容加载失败'"
        :description="
          recommendationsBlock.forbidden
            ? forbiddenHint(recommendationsBlock.forbidden)
            : `${recommendationsBlock.error}，请稍后重试。`
        "
      >
        <template v-if="!recommendationsBlock.forbidden" #action>
          <el-button type="primary" @click="loadRecommendations(true)">重试推荐</el-button>
        </template>
      </EmptyState>

      <ul v-else-if="recommendations.length" class="rec__list">
        <li v-for="item in recommendations" :key="item.article_id" class="rec__item">
          <el-card shadow="hover" class="rec__card">
            <el-button class="rec__link" text @click="openArticle(item.article_id)">
              <el-tag size="small" effect="light">{{ categoryName(item.category ?? '') }}</el-tag>
              <span class="rec__item-title">{{ item.title }}</span>
              <span class="rec__meta">
                <span class="rec__time">{{
                  formatRelativeTime(displayPublishedAt(item.published_at, item.published_at_utc))
                }}</span>
                <ScoreBadge
                  :score="resolveValueScore(item)"
                  :band="item.value_band ?? null"
                  label="价值"
                />
              </span>
            </el-button>
          </el-card>
        </li>
      </ul>

      <EmptyState
        v-else
        variant="no-data"
        title="暂无推荐内容"
        description="等后端分析完文章后，这里会按内容质量与个性化偏好展示 Top10。"
      />
    </section>

    <!-- 分类分布（辅助信息，不是规范要求，但首页没有数据分布会显得空） -->
    <section
      v-if="
        (distributionBlock.loading && !distributionBlock.loaded) ||
        (distributionBlock.error && !distributionBlock.loaded) ||
        categoryCounts.length ||
        distributionBlock.stale
      "
      class="dist"
      :data-state="distributionState"
    >
      <h2 class="dist__title">公告分类分布</h2>
      <div v-if="distributionBlock.stale && !distributionBlock.forbidden" class="block-stale-row">
        <p class="block-stale" role="status" aria-live="polite">更新失败，显示上次结果</p>
        <el-button size="small" @click="loadDistribution(true)">重试分类分布</el-button>
      </div>
      <SkeletonList v-if="distributionBlock.loading && !distributionBlock.loaded" :rows="2" />
      <EmptyState
        v-else-if="distributionBlock.error && !distributionBlock.loaded"
        variant="error"
        :title="distributionBlock.forbidden ? '无权限查看分类分布' : '分类分布加载失败'"
        :description="
          distributionBlock.forbidden
            ? forbiddenHint(distributionBlock.forbidden)
            : distributionBlock.error
        "
      >
        <template v-if="!distributionBlock.forbidden" #action>
          <el-button type="primary" @click="loadDistribution(true)">重试分类分布</el-button>
        </template>
      </EmptyState>
      <ul v-else-if="categoryCounts.length" class="dist__list">
        <li v-for="item in categoryCounts" :key="item.id" class="dist__item">
          <RouterLink :to="{ name: 'search', query: { category: item.id } }" class="dist__link">
            <span class="dist__name">{{ item.name }}</span>
            <el-progress
              class="dist__bar"
              :aria-label="`${item.name}公告占比`"
              :percentage="
                totalArticles ? Math.min(100, Math.round((item.count / totalArticles) * 100)) : 0
              "
              :show-text="false"
              :stroke-width="8"
            />
            <span class="dist__count num">{{ item.count }}</span>
          </RouterLink>
        </li>
      </ul>
    </section>
  </section>
</template>

<style scoped>
.home {
  max-width: var(--layout-max-width);
  margin: 0 auto;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-6);
}

.home > * {
  min-width: 0;
}

.home__title {
  margin: 0;
  font-size: var(--font-size-h2);
}

.home__subtitle {
  margin: var(--space-1) 0 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.home__refresh {
  color: var(--color-text-disabled);
}

.home__error {
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-base);
  background: var(--color-error-bg);
  color: var(--color-error);
  font-size: var(--font-size-sm);
}

/* ── 概览卡片 ───────────────────────────────────────── */
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: var(--space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}

.cards__link {
  display: grid;
  gap: var(--space-1);
  padding: var(--space-4);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-card);
  background: var(--color-bg);
  color: inherit;
  text-decoration: none;
  transition:
    border-color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out);
}

.cards__link:hover {
  border-color: var(--color-primary-hover);
  box-shadow: var(--shadow-card-hover);
}

.cards__link:active {
  border-color: var(--color-primary-active);
}

.cards__label {
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.cards__value {
  color: var(--color-primary);
  font-size: 28px;
  font-weight: var(--font-weight-bold);
  line-height: 1.2;
}

.cards__unit {
  margin-left: var(--space-1);
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  font-weight: var(--font-weight-normal);
}

.cards__placeholder {
  color: var(--color-text-disabled);
}

.cards__hint {
  color: var(--color-text-disabled);
  font-size: var(--font-size-xs);
}

/* ── 待办明细 ───────────────────────────────────────── */
.todo {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
}

.todo__title {
  margin: 0;
  font-size: var(--font-size-h3);
}

.todo__list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.todo__link {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-base);
  background: var(--color-bg);
  color: inherit;
  text-decoration: none;
  transition: border-color var(--duration-base) var(--ease-out);
}

.todo__link:hover {
  border-color: var(--color-primary-hover);
}

.todo__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: var(--font-size-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.todo__meta {
  display: flex;
  flex-shrink: 0;
  gap: var(--space-2);
  align-items: center;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.todo__days {
  color: var(--color-success);
}

.todo__days--soon {
  color: var(--color-warning);
}

/* ── 快捷入口 ───────────────────────────────────────── */
.quick {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: var(--space-3);
  margin: 0;
  padding: 0;
  list-style: none;
}

.quick__link {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-card);
  background: var(--color-bg);
  color: inherit;
  text-decoration: none;
  transition:
    border-color var(--duration-base) var(--ease-out),
    background var(--duration-base) var(--ease-out);
}

.quick__link:hover {
  border-color: var(--color-primary-hover);
  background: var(--color-primary-bg);
}

.quick__link:active {
  border-color: var(--color-primary-active);
  background: var(--color-primary-bg-hover);
}

.quick__icon {
  font-size: 20px;
  line-height: 1;
}

.quick__text {
  display: grid;
  gap: 2px;
}

.quick__label {
  color: var(--color-text);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
}

.quick__desc {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

/* ── 推荐列表 ───────────────────────────────────────── */
.rec {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-3);
}

.rec__head {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
}

.rec__title {
  margin: 0;
  font-size: var(--font-size-h3);
}

.rec__hint {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.rec__list {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.rec__item,
.rec__card,
.rec__link,
.todo__item,
.todo__link {
  min-width: 0;
  max-width: 100%;
}

.rec__link {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;

  /* Element Plus 按钮内部包了一层 span，不约束它会按内容最大宽度溢出卡片 */
  overflow: hidden;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--color-split);
  border-radius: var(--radius-card);
  background: var(--color-bg);
  color: inherit;
  font-family: inherit;
  font-size: var(--font-size-body);
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--duration-base) var(--ease-out),
    box-shadow var(--duration-base) var(--ease-out);
}

.rec__link :deep(> span) {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  min-width: 0;
  white-space: normal;
}

.rec__link:hover {
  border-color: var(--color-primary-hover);
  box-shadow: var(--shadow-card);
}

.rec__link:active {
  border-color: var(--color-primary-active);
}

.rec__tag {
  flex-shrink: 0;
  padding: 1px var(--space-2);
  border-radius: var(--radius-tag);
  background: var(--color-primary-bg);
  color: var(--color-primary);
  font-size: var(--font-size-xs);
}

.rec__item-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text);
}

.rec__meta {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  flex-shrink: 0;
}

.rec__time {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

/* ── 分类分布 ───────────────────────────────────────── */
.dist {
  display: grid;
  gap: var(--space-3);
}

.dist__title {
  margin: 0;
  font-size: var(--font-size-h3);
}

.dist__list {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
}

.dist__link {
  display: grid;
  grid-template-columns: 96px 1fr 56px;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-base);
  color: inherit;
  text-decoration: none;
  transition: background var(--duration-base) var(--ease-out);
}

.dist__link:hover {
  background: var(--color-bg-hover);
}

.dist__name {
  color: var(--color-text-secondary);
  font-size: var(--font-size-sm);
}

.dist__bar {
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--color-split);
  overflow: hidden;
}

.dist__fill {
  display: block;
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--color-primary);
  transition: width var(--duration-base) var(--ease-out);
}

.dist__count {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
  text-align: right;
}

.home__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.home__refresh-btn {
  flex-shrink: 0;
}

.block-stale-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.block-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--color-error);
  border-radius: var(--radius-card);
  background: var(--color-error-bg);
  color: var(--color-error);
  font-size: var(--font-size-sm);
}

.block-error__text {
  flex: 1;
  min-width: 0;
  margin: 0;
}

.block-stale {
  flex: 1;
  min-width: 0;
  margin: 0;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-base);
  background: var(--color-warning-bg);
  color: var(--color-warning);
  font-size: var(--font-size-sm);
}

.block-refreshing {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

.cards__skeleton {
  gap: 0;
  margin: 0;
}

.cards__skeleton :deep(.skeleton__item) {
  padding: 0;
  border: 0;
  background: transparent;
}

.todo__loading {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--font-size-sm);
}

@media (max-width: 768px) {
  .home {
    /* 隐式单列轨道默认按 max-content 撑开，长标题会把整页推到 970px */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-4);
  }

  .home > * {
    min-width: 0;
  }

  .rec__head {
    flex-wrap: wrap;
  }

  .rec,
  .rec__list {
    grid-template-columns: minmax(0, 1fr);
  }

  .rec__item,
  .rec__card,
  .rec__link {
    min-width: 0;
    max-width: 100%;
  }

  .rec__link {
    align-items: flex-start;
  }

  .rec__item-title {
    display: block;
    overflow: visible;
    white-space: normal;
    text-overflow: clip;
    line-height: 1.45;
    overflow-wrap: anywhere;
  }

  .todo,
  .todo__list {
    grid-template-columns: minmax(0, 1fr);
  }

  .todo__item,
  .todo__link {
    min-width: 0;
  }

  .todo__name {
    flex: 1;
    min-width: 0;
  }

  .cards,
  .quick {
    grid-template-columns: 1fr;
  }

  .dist__link {
    grid-template-columns: 90px 1fr 48px;
  }
}

@media (max-width: 480px) {
  .dist__link {
    grid-template-columns: 76px 1fr 40px;
    gap: var(--space-2);
  }
}
</style>
