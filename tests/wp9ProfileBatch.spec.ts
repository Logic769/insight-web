/** WP9 v2 收藏批量删除页面整合测试：优先批量端点、仅 removed/favorite_total 对账、503 同 key 重试、409 无重试。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { FavoriteItem, HistoryItem, BatchDeleteResponse } from '@/api/account'
import { HttpError } from '@/api/http'

const accountApi = vi.hoisted(() => ({
  batchRemoveFavorites: vi.fn(),
  clearHistory: vi.fn(),
  createIdempotencyKey: vi.fn(),
  getPreferences: vi.fn(),
  listFavorites: vi.fn(),
  listHistory: vi.fn(),
  removeFavorite: vi.fn(),
  savePreferences: vi.fn(),
}))
const authApi = vi.hoisted(() => ({ changePassword: vi.fn() }))
const industriesApi = vi.hoisted(() => ({ listIndustries: vi.fn() }))
vi.mock('@/api/account', () => accountApi)
vi.mock('@/api/auth', () => authApi)
vi.mock('@/api/industries', () => industriesApi)

import { useAuthStore } from '@/stores/auth'
import ProfileView from '@/views/ProfileView.vue'

const Blank = { template: '<div />' }
const USER = {
  id: 1,
  username: 'alice',
  display_name: '张小明',
  department: '政策研究室',
  role: 'user',
  status: 'active',
  must_change_password: false,
  last_login_at: null,
  created_at: '2026-11-01T08:00:00Z',
  updated_at: '2026-11-01T08:00:00Z',
  is_admin: false,
}
function favorite(id: string): FavoriteItem {
  return {
    article_id: id,
    favorited_at: '2026-11-20T08:00:00Z',
    title: '收藏公告 ' + id,
    source: 'demo_source_a',
    url: 'https://example.com/' + id,
    published_at: '2026-11-19 09:00:00',
    published_at_utc: '2026-11-19 01:00:00',
    category: 'project_application',
    category_confidence: 0.9,
    content_length: 1000,
  }
}
function historyItem(id: string): HistoryItem {
  return {
    article_id: id,
    viewed_at: '2026-11-20T09:00:00Z',
    title: '历史公告 ' + id,
    source: 'demo_source_b',
    url: 'https://example.com/' + id,
    published_at: '2026-11-18 09:00:00',
    published_at_utc: '2026-11-18 01:00:00',
    category: 'industry_policy',
    category_confidence: 0.8,
    content_length: 800,
  }
}
function batchResponse(overrides: Partial<BatchDeleteResponse> = {}): BatchDeleteResponse {
  return {
    requested_count: 3,
    unique_count: 3,
    removed_count: 0,
    not_removed_count: 3,
    failed_count: 0,
    favorite_total: 3,
    idempotent_replay: false,
    results: [],
    ...overrides,
  }
}
async function mountProfile(path = '/profile') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/profile', name: 'profile', component: Blank },
      { path: '/article/:id', name: 'article', component: Blank },
      { path: '/login', name: 'login', component: Blank },
    ],
  })
  await router.push(path)
  await router.isReady()
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().applyUser({ ...USER })
  const wrapper = mount(ProfileView, { global: { plugins: [router, pinia] } })
  await flushPromises()
  return { wrapper, router }
}
async function confirmBatch(wrapper: ReturnType<typeof mount>) {
  const all = wrapper.find('.panel__toolbar input[type="checkbox"]')
  await all.setValue(true)
  const button = wrapper.findAll('button').find((node) => node.text().includes('批量取消收藏'))!
  await button.trigger('click')
  const confirm = wrapper.findAll('button').find((node) => node.text().trim() === '确认取消')!
  await confirm.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  vi.clearAllMocks()
  accountApi.listFavorites.mockResolvedValue({
    items: [favorite('f1'), favorite('f2'), favorite('f3')],
    total: 3,
    totalScope: 'exact',
    count: 3,
    hasMore: false,
  })
  accountApi.listHistory.mockResolvedValue({
    items: [historyItem('h1')],
    total: 1,
    totalScope: 'exact',
    count: 1,
    hasMore: false,
  })
  accountApi.createIdempotencyKey.mockReturnValue('generated-key-1')
  accountApi.removeFavorite.mockResolvedValue({ article_id: 'f1', removed: true })
  accountApi.clearHistory.mockResolvedValue(undefined)
  accountApi.getPreferences.mockResolvedValue({
    industries: [],
    push_enabled: true,
    digest_time: '09:00',
  })
  industriesApi.listIndustries.mockResolvedValue([])
})

describe('WP9 ProfileView 批量取消收藏（batch-delete 优先）', () => {
  it('调用 batchRemoveFavorites 带 Idempotency-Key；只移除 removed/already_absent，用 favorite_total 对账', async () => {
    accountApi.batchRemoveFavorites.mockResolvedValue(
      batchResponse({
        removed_count: 1,
        not_removed_count: 2,
        favorite_total: 1,
        results: [
          {
            article_id: 'f1',
            status: 'removed',
            removed: true,
            removed_count: 1,
            code: null,
            retryable: false,
          },
          {
            article_id: 'f2',
            status: 'already_absent',
            removed: false,
            removed_count: 0,
            code: 'not_favorited',
            retryable: false,
          },
          {
            article_id: 'f3',
            status: 'invalid',
            removed: false,
            removed_count: 0,
            code: 'invalid_article_id',
            retryable: false,
          },
        ],
      }),
    )
    const { wrapper } = await mountProfile()
    await confirmBatch(wrapper)
    expect(accountApi.removeFavorite).not.toHaveBeenCalled()
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(1)
    const [ids, options] = accountApi.batchRemoveFavorites.mock.calls[0] as [
      string[],
      { idempotencyKey?: string },
    ]
    expect(ids).toEqual(['f1', 'f2', 'f3'])
    expect(options.idempotencyKey).toBe('generated-key-1')
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    expect(wrapper.text()).not.toContain('收藏公告 f2')
    // invalid 保留并逐项提示；不可重试项不显示重试入口
    expect(wrapper.text()).toContain('收藏公告 f3')
    expect(wrapper.find('.failed-ops').text()).toContain('无效的文章 ID')
    expect(
      wrapper.findAll('.failed-ops button').filter((node) => node.text().trim() === '重试'),
    ).toHaveLength(0)
    expect(wrapper.text()).toContain('实际删除 1 / 未删除 2')
    expect(wrapper.text()).toContain('成功 1 / 未变更 1 / 无效或失败 1')
    // 总数用服务端 favorite_total 覆盖，而不是本地按 HTTP 成功数猜测
    expect(wrapper.text()).toContain('共 1 条')
  })

  it('503 retryable：保留列表与总数、不先扣减，重试复用同一 Idempotency-Key，不渲染内部 details', async () => {
    accountApi.batchRemoveFavorites.mockRejectedValueOnce(
      new HttpError(503, '数据库繁忙，请稍后重试', {
        code: 50301,
        machineCode: 'db_busy',
        retryable: true,
        retryAfterSeconds: 1,
        details: { provider: 'secret-provider-raw' },
      }),
    )
    const { wrapper } = await mountProfile()
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('f1'), favorite('f2')],
      total: 2,
      totalScope: 'exact',
      count: 2,
      hasMore: false,
    })
    // 重新挂载以使用 2 条收藏
    const second = await mountProfile()
    accountApi.batchRemoveFavorites.mockResolvedValueOnce(
      batchResponse({
        requested_count: 2,
        unique_count: 2,
        removed_count: 1,
        not_removed_count: 1,
        favorite_total: 0,
        idempotent_replay: false,
        results: [
          {
            article_id: 'f1',
            status: 'removed',
            removed: true,
            removed_count: 1,
            code: null,
            retryable: false,
          },
          {
            article_id: 'f2',
            status: 'already_absent',
            removed: false,
            removed_count: 0,
            code: 'not_favorited',
            retryable: false,
          },
        ],
      }),
    )
    await confirmBatch(second.wrapper)
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(1)
    const firstCall = accountApi.batchRemoveFavorites.mock.calls[0] as [
      string[],
      { idempotencyKey?: string },
    ]
    expect(firstCall[1].idempotencyKey).toBe('generated-key-1')
    // 失败后保留原列表与原总数，显示 user-safe 原因，且不泄漏 details
    expect(second.wrapper.text()).toContain('收藏公告 f1')
    expect(second.wrapper.text()).toContain('收藏公告 f2')
    expect(second.wrapper.text()).toContain('共 2 条')
    expect(second.wrapper.text()).toContain('数据库繁忙，请稍后重试')
    expect(second.wrapper.text()).not.toContain('secret-provider-raw')
    expect(second.wrapper.find('.failed-ops').text()).toContain('数据库繁忙，请稍后重试')
    const retryAll = second.wrapper
      .findAll('.failed-ops button')
      .find((node) => node.text().includes('重试失败项'))!
    expect(retryAll).toBeTruthy()
    await retryAll.trigger('click')
    await flushPromises()
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(2)
    const retryCall = accountApi.batchRemoveFavorites.mock.calls[1] as [
      string[],
      { idempotencyKey?: string },
    ]
    // 503/超时结果未知：重试必须复用同一 key
    expect(retryCall[1].idempotencyKey).toBe('generated-key-1')
    expect(second.wrapper.text()).not.toContain('收藏公告 f1')
    expect(second.wrapper.text()).not.toContain('收藏公告 f2')
    expect(second.wrapper.text()).toContain('还没有收藏任何公告')
    expect(wrapper).toBeTruthy()
  })

  it('409 idempotency_key_conflict：不自动重试、保留列表、给出冲突提示且不显示重试入口', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('f1'), favorite('f2')],
      total: 2,
      totalScope: 'exact',
      count: 2,
      hasMore: false,
    })
    accountApi.batchRemoveFavorites.mockRejectedValue(
      new HttpError(409, '幂等键已用于不同的请求', {
        code: 40904,
        machineCode: 'idempotency_key_conflict',
        retryable: false,
      }),
    )
    const { wrapper } = await mountProfile()
    await confirmBatch(wrapper)
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(1)
    expect(accountApi.removeFavorite).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('收藏公告 f2')
    expect(wrapper.text()).toContain('共 2 条')
    expect(wrapper.text()).toContain('幂等键已用于不同的请求')
    expect(wrapper.text()).toContain('取消收藏失败')
    expect(
      wrapper.findAll('.failed-ops button').filter((node) => node.text().includes('重试')),
    ).toHaveLength(0)
  })

  it('200 中 retryable failed 项：保留该项并可逐项重试（新操作不复用已缓存 key）', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('f1'), favorite('f2')],
      total: 2,
      totalScope: 'exact',
      count: 2,
      hasMore: false,
    })
    accountApi.batchRemoveFavorites.mockResolvedValue(
      batchResponse({
        requested_count: 2,
        unique_count: 2,
        removed_count: 1,
        not_removed_count: 1,
        failed_count: 1,
        favorite_total: 1,
        results: [
          {
            article_id: 'f1',
            status: 'removed',
            removed: true,
            removed_count: 1,
            code: null,
            retryable: false,
          },
          {
            article_id: 'f2',
            status: 'failed',
            removed: false,
            removed_count: 0,
            code: 'db_busy',
            retryable: true,
          },
        ],
      }),
    )
    const { wrapper } = await mountProfile()
    await confirmBatch(wrapper)
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('收藏公告 f2')
    expect(wrapper.text()).toContain('共 1 条')
    const retryButton = wrapper
      .findAll('.failed-ops button')
      .find((node) => node.text().trim() === '重试')!
    expect(retryButton).toBeTruthy()
    await retryButton.trigger('click')
    await flushPromises()
    expect(accountApi.removeFavorite).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).not.toContain('收藏公告 f2')
  })

  it('favorites total_scope=lower_bound 时展示“至少 N 条”，不显示精确总数', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('f1')],
      total: 25,
      totalScope: 'lower_bound',
      count: 1,
      hasMore: true,
    })
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('至少 25 条')
    expect(wrapper.text()).not.toContain('共 25 条')
  })

  it('缺失 total_scope 时保守展示“至少 N 条（总数未确认）”，不宣称精确总数', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('f1')],
      total: 25,
    })
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('至少 25 条（总数未确认）')
    expect(wrapper.text()).not.toContain('共 25 条')
  })

  it('批删 503 后单条失败项重试：复用原批次 Idempotency-Key 与原请求体重放并对账', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('f1'), favorite('f2')],
      total: 2,
      totalScope: 'exact',
      count: 2,
      hasMore: false,
    })
    accountApi.batchRemoveFavorites.mockRejectedValueOnce(
      new HttpError(503, '数据库繁忙，请稍后重试', {
        code: 50301,
        machineCode: 'db_busy',
        retryable: true,
        retryAfterSeconds: 1,
      }),
    )
    accountApi.batchRemoveFavorites.mockResolvedValueOnce(
      batchResponse({
        requested_count: 2,
        unique_count: 2,
        removed_count: 1,
        not_removed_count: 1,
        favorite_total: 0,
        idempotent_replay: true,
        results: [
          {
            article_id: 'f1',
            status: 'removed',
            removed: true,
            removed_count: 1,
            code: null,
            retryable: false,
          },
          {
            article_id: 'f2',
            status: 'already_absent',
            removed: false,
            removed_count: 0,
            code: 'not_favorited',
            retryable: false,
          },
        ],
      }),
    )
    const { wrapper } = await mountProfile()
    await confirmBatch(wrapper)
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(1)
    const firstCall = accountApi.batchRemoveFavorites.mock.calls[0] as [
      string[],
      { idempotencyKey?: string },
    ]
    expect(wrapper.text()).toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('收藏公告 f2')
    // 点击失败项 f1 的单条“重试”按钮（不是聚合重试）
    const singleRetry = wrapper
      .findAll('.failed-ops__item')
      .find((item) => item.text().includes('收藏公告 f1'))!
      .findAll('button')
      .find((node) => node.text().trim() === '重试')!
    await singleRetry.trigger('click')
    await flushPromises()
    expect(accountApi.removeFavorite).not.toHaveBeenCalled()
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(2)
    const secondCall = accountApi.batchRemoveFavorites.mock.calls[1] as [
      string[],
      { idempotencyKey?: string },
    ]
    // 必须同 key + 同原始 body 才能命中服务端重放，不能退化为无 key 单条 DELETE
    expect(secondCall[0]).toEqual(firstCall[0])
    expect(secondCall[1].idempotencyKey).toBe(firstCall[1].idempotencyKey)
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    expect(wrapper.text()).not.toContain('收藏公告 f2')
    expect(wrapper.text()).toContain('服务端幂等重放')
    expect(wrapper.text()).toContain('还没有收藏任何公告')
  })

  it('200 缺 results 但带 favorite_total：应用服务端总数并重拉列表对账', async () => {
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({
        items: [favorite('f1'), favorite('f2')],
        total: 2,
        totalScope: 'exact',
        count: 2,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        items: [favorite('f2')],
        total: 1,
        totalScope: 'exact',
        count: 1,
        hasMore: false,
      })
    accountApi.batchRemoveFavorites.mockResolvedValueOnce(
      batchResponse({
        requested_count: 2,
        unique_count: 2,
        removed_count: 0,
        not_removed_count: 2,
        favorite_total: 1,
        results: [],
      }),
    )
    const { wrapper } = await mountProfile()
    await confirmBatch(wrapper)
    await flushPromises()
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('共 1 条')
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('收藏公告 f2')
  })

  it('404/405 回退缺 removed 字段：不擅自确认移除，保留失败并重拉列表对账', async () => {
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({
        items: [favorite('f1'), favorite('f2')],
        total: 2,
        totalScope: 'exact',
        count: 2,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        items: [favorite('f2')],
        total: 1,
        totalScope: 'exact',
        count: 1,
        hasMore: false,
      })
    const unconfirmed = batchResponse({
      requested_count: 2,
      unique_count: 2,
      removed_count: 0,
      not_removed_count: 2,
      failed_count: 2,
      results: [
        {
          article_id: 'f1',
          status: 'failed',
          removed: false,
          removed_count: 0,
          code: 'unconfirmed_remove',
          retryable: true,
        },
        {
          article_id: 'f2',
          status: 'failed',
          removed: false,
          removed_count: 0,
          code: 'unconfirmed_remove',
          retryable: true,
        },
      ],
    })
    delete unconfirmed.favorite_total
    accountApi.batchRemoveFavorites.mockResolvedValueOnce(unconfirmed)
    const { wrapper } = await mountProfile()
    await confirmBatch(wrapper)
    await flushPromises()
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).not.toContain('收藏公告 f1')
    expect(wrapper.text()).toContain('收藏公告 f2')
    expect(wrapper.text()).toContain('共 1 条')
  })

  it('lower_bound + has_more 允许再多翻一页（AppPager 页数与请求 offset）', async () => {
    accountApi.listFavorites.mockReset()
    accountApi.listFavorites
      .mockResolvedValueOnce({
        items: [favorite('f1'), favorite('f2')],
        total: 20,
        totalScope: 'lower_bound',
        count: 2,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        items: [favorite('f21')],
        total: 21,
        totalScope: 'exact',
        count: 1,
        hasMore: false,
      })
    const { wrapper } = await mountProfile()
    expect(wrapper.text()).toContain('至少 20 条')
    expect(wrapper.find('.pager__summary').text()).toContain('第 1 / 2 页')
    expect(wrapper.find('.pager__summary').text()).not.toContain('第 1 / 1 页')
    const pager = wrapper.findComponent({ name: 'AppPager' })
    pager.vm.$emit('update:page', 2)
    await flushPromises()
    expect(accountApi.listFavorites).toHaveBeenCalledTimes(2)
    expect(accountApi.listFavorites.mock.calls[1]![1]).toBe(20)
    expect(wrapper.text()).toContain('收藏公告 f21')
  })

  it('历史列表缺失 total_scope 时保守展示“至少 N 条（总数未确认）”', async () => {
    accountApi.listHistory.mockResolvedValue({
      items: [historyItem('h1')],
      total: 25,
    })
    const { wrapper } = await mountProfile('/profile?tab=history')
    expect(wrapper.text()).toContain('最近浏览至少 25 条（总数未确认）')
    expect(wrapper.text()).not.toContain('最近浏览 25 条')
  })

  it('同一页两个不同 key 批次先后 503：聚合重试按失败上下文分组，各组用各自原 key/原请求体', async () => {
    accountApi.listFavorites.mockResolvedValue({
      items: [favorite('a'), favorite('b'), favorite('c'), favorite('d')],
      total: 4,
      totalScope: 'exact',
      count: 4,
      hasMore: false,
    })
    accountApi.createIdempotencyKey.mockReset()
    accountApi.createIdempotencyKey
      .mockReturnValueOnce('key-batch-1')
      .mockReturnValueOnce('key-batch-2')
    const busy = () =>
      new HttpError(503, '数据库繁忙，请稍后重试', {
        code: 50301,
        machineCode: 'db_busy',
        retryable: true,
        retryAfterSeconds: 1,
      })
    const removedResponse = (ids: string[], total: number) =>
      batchResponse({
        requested_count: ids.length,
        unique_count: ids.length,
        removed_count: ids.length,
        not_removed_count: 0,
        favorite_total: total,
        idempotent_replay: true,
        results: ids.map((id) => ({
          article_id: id,
          status: 'removed',
          removed: true,
          removed_count: 1,
          code: null,
          retryable: false,
        })),
      })
    accountApi.batchRemoveFavorites
      .mockRejectedValueOnce(busy())
      .mockRejectedValueOnce(busy())
      .mockResolvedValueOnce(removedResponse(['a', 'b'], 2))
      .mockResolvedValueOnce(removedResponse(['c', 'd'], 0))
    const { wrapper } = await mountProfile()
    const itemChecks = () => wrapper.findAll('.list__item .el-checkbox input')
    const confirmBatch = async () => {
      await wrapper
        .findAll('button')
        .find((node) => node.text().includes('批量取消收藏'))!
        .trigger('click')
      await wrapper
        .findAll('button')
        .find((node) => node.text().trim() === '确认取消')!
        .trigger('click')
      await flushPromises()
    }
    // 第一批 [a,b] 503
    await itemChecks()[0]!.setValue(true)
    await itemChecks()[1]!.setValue(true)
    await confirmBatch()
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(1)
    const firstKey = (
      accountApi.batchRemoveFavorites.mock.calls[0] as [string[], { idempotencyKey?: string }]
    )[1].idempotencyKey
    expect(firstKey).toBe('key-batch-1')
    // 第二批 [c,d] 503（取消前一批勾选，改勾 c/d）
    await itemChecks()[0]!.setValue(false)
    await itemChecks()[1]!.setValue(false)
    await itemChecks()[2]!.setValue(true)
    await itemChecks()[3]!.setValue(true)
    await confirmBatch()
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(2)
    const secondKey = (
      accountApi.batchRemoveFavorites.mock.calls[1] as [string[], { idempotencyKey?: string }]
    )[1].idempotencyKey
    expect(secondKey).toBe('key-batch-2')
    expect(firstKey).not.toBe(secondKey)
    expect(wrapper.findAll('.failed-ops__item')).toHaveLength(4)
    // 聚合成败项重试：必须分两组分别用原 key/原 ids 重放，而不是只重放第一组
    const retryAll = wrapper
      .findAll('.failed-ops button')
      .find((node) => node.text().includes('重试失败项'))!
    await retryAll.trigger('click')
    for (let i = 0; i < 4; i += 1) await flushPromises()
    expect(accountApi.batchRemoveFavorites).toHaveBeenCalledTimes(4)
    const group1 = accountApi.batchRemoveFavorites.mock.calls[2] as [
      string[],
      { idempotencyKey?: string },
    ]
    const group2 = accountApi.batchRemoveFavorites.mock.calls[3] as [
      string[],
      { idempotencyKey?: string },
    ]
    expect(group1[0]).toEqual(['a', 'b'])
    expect(group1[1].idempotencyKey).toBe('key-batch-1')
    expect(group2[0]).toEqual(['c', 'd'])
    expect(group2[1].idempotencyKey).toBe('key-batch-2')
    expect(accountApi.removeFavorite).not.toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('收藏公告 a')
    expect(wrapper.text()).not.toContain('收藏公告 b')
    expect(wrapper.text()).not.toContain('收藏公告 c')
    expect(wrapper.text()).not.toContain('收藏公告 d')
    expect(wrapper.text()).toContain('还没有收藏任何公告')
    expect(wrapper.find('.failed-ops').exists()).toBe(false)
  })
})
