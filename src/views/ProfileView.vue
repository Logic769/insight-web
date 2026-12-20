<script setup lang="ts">
/**
 * 个人中心。
 * 对照规范 2.2.1（二）模块六：
 * （1）个人信息区：头像、姓名、部门、账号创建时间（来自 /v1/auth/me）
 * （2）我的收藏：展示 /v1/me/favorites，支持取消收藏与批量操作
 * （3）浏览历史：/v1/me/history，按时间倒序，支持清空
 * （4）个性化设置：关注领域、消息推送开关、推送时间偏好，保存到 /v1/me/preferences
 * （5）修改密码：验证原密码，新密码满足大小写+数字+特殊字符且 ≥8 位（后端 /v1/auth/password）
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
// 显式 import 不会被 ElementPlusResolver 注入样式，必须手动引入 message 的 CSS。
import 'element-plus/es/components/message/style/css'
import { useAuthStore } from '@/stores/auth'
import { useNarrowViewport } from '@/composables/useNarrowViewport'
import { categoryName } from '@/constants/categories'
import { formatLocalDateTime, formatRelativeTime } from '@/utils/format'
import AppPager from '@/components/AppPager.vue'
import EmptyState from '@/components/EmptyState.vue'
import { HttpError } from '@/api/http'
import {
  clearHistory as clearHistoryApi,
  getPreferences,
  listFavorites,
  listHistory,
  removeFavorite,
  savePreferences as savePreferencesApi,
  type FavoriteItem,
  type HistoryItem,
  type Preferences as ApiPreferences,
} from '@/api/account'
import { changePassword } from '@/api/auth'
import { listIndustries, type IndustryStat } from '@/api/industries'
import { passwordRules } from '@/utils/password'

const auth = useAuthStore()
const route = useRoute()
const { isNarrow } = useNarrowViewport()

type TabKey = 'favorites' | 'history' | 'settings' | 'password'
const TAB_KEYS: TabKey[] = ['favorites', 'history', 'settings', 'password']

function initialTab(): TabKey {
  const raw = route.query.tab
  return typeof raw === 'string' && (TAB_KEYS as string[]).includes(raw)
    ? (raw as TabKey)
    : 'favorites'
}

const activeTab = ref<TabKey>(initialTab())

const favorites = ref<FavoriteItem[]>([])
const history = ref<HistoryItem[]>([])
const selectedIds = ref<string[]>([])
const favoritesLoading = ref(false)
const favoritesError = ref('')
const historyLoading = ref(false)
const historyError = ref('')
const favoritesTotal = ref(0)
const historyTotal = ref(0)
const PAGE_SIZE_OPTIONS = [10, 20, 50]
const favoritesPage = ref(1)
const favoritesPageSize = ref(20)
const historyPage = ref(1)
const historyPageSize = ref(20)
const favoritesTotalPages = computed(() =>
  Math.max(1, Math.ceil(favoritesTotal.value / favoritesPageSize.value)),
)
const historyTotalPages = computed(() =>
  Math.max(1, Math.ceil(historyTotal.value / historyPageSize.value)),
)
let favoritesRequestId = 0
let historyRequestId = 0

function flash(message: string): void {
  ElMessage({
    message,
    type: message.includes('失败') ? 'error' : 'success',
    duration: 2500,
    showClose: true,
  })
}

function describeError(error: unknown): string {
  return error instanceof HttpError
    ? error.message
    : error instanceof Error
      ? error.message
      : '请求失败'
}

async function loadFavorites(): Promise<void> {
  const requestId = ++favoritesRequestId
  favoritesLoading.value = true
  favoritesError.value = ''
  try {
    const result = await listFavorites(
      favoritesPageSize.value,
      (favoritesPage.value - 1) * favoritesPageSize.value,
    )
    if (requestId !== favoritesRequestId) return
    // 删掉当前页最后一条后页码可能越界：回到最后一页重取
    const lastPage = Math.max(1, Math.ceil(result.total / favoritesPageSize.value))
    if (result.items.length === 0 && result.total > 0 && favoritesPage.value > lastPage) {
      favoritesPage.value = lastPage
      await loadFavorites()
      return
    }
    favorites.value = result.items
    favoritesTotal.value = result.total
  } catch (error) {
    if (requestId === favoritesRequestId) favoritesError.value = describeError(error)
  } finally {
    if (requestId === favoritesRequestId) favoritesLoading.value = false
  }
}

async function loadHistory(): Promise<void> {
  const requestId = ++historyRequestId
  historyLoading.value = true
  historyError.value = ''
  try {
    const result = await listHistory(
      historyPageSize.value,
      (historyPage.value - 1) * historyPageSize.value,
    )
    if (requestId !== historyRequestId) return
    const lastPage = Math.max(1, Math.ceil(result.total / historyPageSize.value))
    if (result.items.length === 0 && result.total > 0 && historyPage.value > lastPage) {
      historyPage.value = lastPage
      await loadHistory()
      return
    }
    history.value = result.items
    historyTotal.value = result.total
  } catch (error) {
    if (requestId === historyRequestId) historyError.value = describeError(error)
  } finally {
    if (requestId === historyRequestId) historyLoading.value = false
  }
}

function changeFavoritesPage(page: number): void {
  if (page < 1 || page > favoritesTotalPages.value || page === favoritesPage.value) return
  favoritesPage.value = page
  selectedIds.value = []
  void loadFavorites()
}

function changeFavoritesPageSize(size: number): void {
  if (size === favoritesPageSize.value) return
  favoritesPageSize.value = size
  favoritesPage.value = 1
  selectedIds.value = []
  void loadFavorites()
}

function changeHistoryPage(page: number): void {
  if (page < 1 || page > historyTotalPages.value || page === historyPage.value) return
  historyPage.value = page
  void loadHistory()
}

function changeHistoryPageSize(size: number): void {
  if (size === historyPageSize.value) return
  historyPageSize.value = size
  historyPage.value = 1
  void loadHistory()
}

onMounted(() => {
  void loadFavorites()
  void loadHistory()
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
const allSelected = computed(
  () => favorites.value.length > 0 && selectedIds.value.length === favorites.value.length,
)

function toggleSelect(id: string): void {
  const index = selectedIds.value.indexOf(id)
  if (index >= 0) selectedIds.value.splice(index, 1)
  else selectedIds.value.push(id)
}

function toggleSelectAll(): void {
  selectedIds.value = allSelected.value ? [] : favorites.value.map((item) => item.article_id)
}

async function removeFavorites(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const results = await Promise.allSettled(ids.map((id) => removeFavorite(id)))
  const removed = new Set(ids.filter((_, index) => results[index]?.status === 'fulfilled'))
  if (removed.size === 0) {
    flash('取消收藏失败，请稍后重试')
    return
  }
  favorites.value = favorites.value.filter((item) => !removed.has(item.article_id))
  favoritesTotal.value = Math.max(0, favoritesTotal.value - removed.size)
  selectedIds.value = selectedIds.value.filter((id) => !removed.has(id))
  flash(`已取消收藏 ${removed.size} 条${removed.size < ids.length ? '（部分失败）' : ''}`)
  // 本页被删空但还有其它页：重取当前页或回退到上一页，不能直接显示「还没有收藏」
  if (favorites.value.length === 0 && favoritesTotal.value > 0) void loadFavorites()
}

function removeOne(id: string): void {
  void removeFavorites([id])
}

function removeSelected(): void {
  if (selectedIds.value.length === 0) return
  void removeFavorites([...selectedIds.value])
}

// ── 浏览历史 ───────────────────────────────────────────
async function clearHistory(): Promise<void> {
  try {
    await clearHistoryApi()
    history.value = []
    historyTotal.value = 0
    historyPage.value = 1
    flash('浏览历史已清空')
  } catch (error) {
    flash(`清空失败：${describeError(error)}`)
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
let preferencesLoaded = false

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
  if (preferencesLoaded) return
  const requestId = ++preferencesRequestId
  preferencesLoading.value = true
  preferencesError.value = ''
  try {
    const payload = await getPreferences()
    if (requestId !== preferencesRequestId) return
    if (!preferencesDirty) applyPreferences(payload)
    preferencesLoaded = true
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
    preferencesLoaded = true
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
    <div v-if="activeTab === 'favorites'" class="panel">
      <el-alert
        v-if="favoritesError"
        :title="favoritesError"
        type="error"
        show-icon
        :closable="false"
        class="profile__notify"
      />
      <el-skeleton v-if="favoritesLoading" :rows="3" animated />
      <div v-if="favorites.length" class="panel__toolbar">
        <el-checkbox :model-value="allSelected" @change="toggleSelectAll">
          全选本页（共 {{ favoritesTotal }} 条）
        </el-checkbox>
        <el-button type="danger" :disabled="selectedIds.length === 0" @click="removeSelected">
          批量取消收藏（{{ selectedIds.length }}）
        </el-button>
      </div>

      <ul v-if="favorites.length" class="list">
        <li v-for="item in favorites" :key="item.article_id" class="list__item">
          <el-checkbox
            :model-value="selectedIds.includes(item.article_id)"
            :aria-label="`选择 ${item.title}`"
            @change="toggleSelect(item.article_id)"
          />
          <RouterLink :to="{ name: 'article', params: { id: item.article_id } }" class="list__link">
            <el-tag size="small" effect="light">{{ categoryName(item.category ?? '') }}</el-tag>
            <span class="list__title">{{ item.title }}</span>
            <span class="list__meta">
              {{ item.source }} · 收藏于 {{ formatRelativeTime(item.favorited_at) }}
            </span>
          </RouterLink>
          <el-button link type="primary" @click="removeOne(item.article_id)">取消收藏</el-button>
        </li>
      </ul>

      <EmptyState
        v-else-if="!favoritesLoading && !favoritesError"
        variant="no-data"
        title="还没有收藏任何公告"
        description="在公告详情页点「收藏」即可加入这里。"
      />

      <AppPager
        v-if="favoritesTotal > 0"
        :page="favoritesPage"
        :total-pages="favoritesTotalPages"
        :page-size="favoritesPageSize"
        :page-size-options="PAGE_SIZE_OPTIONS"
        :total="favoritesTotal"
        @update:page="changeFavoritesPage"
        @update:page-size="changeFavoritesPageSize"
      />
    </div>

    <!-- 浏览历史 -->
    <div v-else-if="activeTab === 'history'" class="panel">
      <el-alert
        v-if="historyError"
        :title="historyError"
        type="error"
        show-icon
        :closable="false"
        class="profile__notify"
      />
      <el-skeleton v-if="historyLoading" :rows="3" animated />
      <div v-if="history.length" class="panel__toolbar">
        <span class="panel__hint">最近浏览 {{ historyTotal }} 条（按时间倒序）</span>
        <el-button type="danger" plain @click="clearHistory">清空历史</el-button>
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
        v-else-if="!historyLoading && !historyError"
        variant="no-data"
        title="还没有浏览记录"
        description="浏览过的公告会自动记录在这里。"
      />

      <AppPager
        v-if="historyTotal > 0"
        :page="historyPage"
        :total-pages="historyTotalPages"
        :page-size="historyPageSize"
        :page-size-options="PAGE_SIZE_OPTIONS"
        :total="historyTotal"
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
      <el-skeleton v-if="preferencesLoading" :rows="3" animated />
      <template v-else>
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
          <p v-if="industriesError" class="settings__hint" role="alert">{{ industriesError }}</p>
          <p v-else-if="!industryOptions.length" class="settings__hint">暂无可选行业</p>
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

        <el-button type="primary" :loading="preferencesSaving" @click="savePreferences">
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
  align-items: center;
  gap: var(--space-3);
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

  .profile__fields :deep(.el-descriptions__label) {
    width: 82px;
  }
}
</style>
