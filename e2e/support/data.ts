import type { AuthUser } from '../../src/api/auth'
import type {
  ArticleDetail,
  ArticleChecklist,
  ChecklistItem,
  ExtractionField,
} from '../../src/api/article'
import type { ArticleListItem, ArticleSort } from '../../src/api/articles'
import type { SearchItem, SearchPayload, SearchGroup } from '../../src/api/search'
import type { CategoryDef, CategoryStat } from '../../src/api/category'
import type { RecommendationItem, TodoItem } from '../../src/api/dashboard'
import type { SourceStat } from '../../src/api/sources'
import type { IndustryStat } from '../../src/api/industries'
import type { TagDef } from '../../src/api/tags'
import type { NotificationItem } from '../../src/api/notifications'
import type { Job } from '../../src/api/jobs'

/** All fixture data is synthetic; no real tokens, personal data or article bodies. */

const shanghaiDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function ymd(base: Date = new Date()): string {
  return shanghaiDay.format(base)
}

export function addDays(base: Date, days: number): Date {
  return new Date(base.getTime() + days * 86_400_000)
}

export function daysAgo(days: number, base: Date = new Date()): string {
  return ymd(addDays(base, -days))
}

export function daysFromNow(days: number, base: Date = new Date()): string {
  return ymd(addDays(base, days))
}

export const USER_A: AuthUser = {
  id: 7,
  username: 'alice',
  display_name: '测试用户甲',
  department: '综合处',
  role: 'user',
  status: 'active',
  must_change_password: false,
  last_login_at: '2026-12-01T08:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-01T08:00:00Z',
  is_admin: false,
}

export const USER_B: AuthUser = {
  id: 8,
  username: 'bob',
  display_name: '测试用户乙',
  department: '信息中心',
  role: 'user',
  status: 'active',
  must_change_password: false,
  last_login_at: '2026-12-02T08:00:00Z',
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-12-02T08:00:00Z',
  is_admin: false,
}

export const USER_TEMP: AuthUser = {
  ...USER_A,
  id: 9,
  username: 'tempuser',
  display_name: '临时密码用户',
  must_change_password: true,
}

export const ADMIN: AuthUser = {
  ...USER_A,
  id: 1,
  username: 'admin',
  display_name: '系统管理员',
  department: '信息中心',
  role: 'admin',
  is_admin: true,
}

const TOKEN_BY_USERNAME: Record<string, string> = {
  alice: 'e2e-fake-token-alice',
  bob: 'e2e-fake-token-bob',
  tempuser: 'e2e-fake-token-temp',
  admin: 'e2e-fake-token-admin',
}

export function tokenForUser(user: AuthUser): string {
  return TOKEN_BY_USERNAME[user.username] ?? `e2e-fake-token-${user.username}`
}

const ALL_USERS: AuthUser[] = [USER_A, USER_B, USER_TEMP, ADMIN]

export function userForAuthorization(authorization: string | undefined): AuthUser | null {
  const token = (authorization ?? '').replace(/^Bearer\s+/i, '')
  if (!token) return null
  return ALL_USERS.find((user) => tokenForUser(user) === token) ?? null
}

export function loginData(user: AuthUser): { token: string; expires_at: string; user: AuthUser } {
  return {
    token: tokenForUser(user),
    expires_at: '2027-12-31T23:59:59Z',
    user,
  }
}

export const CATEGORIES: CategoryDef[] = [
  {
    id: 'project_application',
    name: '项目申报',
    description: '项目申报类公告',
    keywords: ['申报'],
    tags: ['policy_release'],
    article_count: 10,
  },
  {
    id: 'industry_policy',
    name: '行业政策',
    description: '行业政策',
    keywords: ['政策'],
    tags: ['policy_release'],
    article_count: 12,
  },
  {
    id: 'talent_application',
    name: '人才申报',
    description: '人才申报',
    keywords: ['人才'],
    tags: [],
    article_count: 3,
  },
  {
    id: 'enterprise_certification',
    name: '企业资质申报',
    description: '企业资质申报',
    keywords: ['资质'],
    tags: [],
    article_count: 2,
  },
  {
    id: 'funding_subsidy',
    name: '资金补贴',
    description: '资金补贴',
    keywords: ['补贴'],
    tags: [],
    article_count: 5,
  },
  {
    id: 'other',
    name: '其他',
    description: '其他',
    keywords: [],
    tags: [],
    article_count: 1,
  },
]

export const CATEGORY_STATS: CategoryStat[] = [
  { category: 'project_application', count: 10, avg_confidence: 0.9 },
  { category: 'industry_policy', count: 12, avg_confidence: 0.85 },
  { category: 'talent_application', count: 3, avg_confidence: 0.8 },
  { category: 'enterprise_certification', count: 2, avg_confidence: 0.78 },
  { category: 'funding_subsidy', count: 5, avg_confidence: 0.82 },
  { category: 'other', count: 1, avg_confidence: 0.6 },
]

export const SOURCES: SourceStat[] = [
  {
    source: 'prov-sci-tech',
    source_filter: 'prov-sci-tech',
    count: 12,
    avg_confidence: 0.9,
    latest_published_at: '2026-12-30T01:00:00Z',
  },
  {
    source: 'city-sme',
    source_filter: 'city-sme',
    count: 5,
    avg_confidence: 0.8,
    latest_published_at: '2026-12-29T01:00:00Z',
  },
]

export const INDUSTRIES: IndustryStat[] = [
  {
    id: 'next_gen_it',
    name: '新一代信息技术',
    description: '新一代信息技术产业',
    keywords: ['软件'],
    article_count: 6,
  },
  {
    id: 'new_energy',
    name: '新能源',
    description: '新能源产业',
    keywords: ['光伏'],
    article_count: 4,
  },
]

export const TAGS: TagDef[] = [
  { id: 'policy_release', name: '政策发布', group: '政策', keywords: [], article_count: 8 },
  { id: 'apply_deadline', name: '申报截止', group: '申报', keywords: [], article_count: 4 },
]

export function articleItem(overrides: Partial<ArticleListItem> = {}): ArticleListItem {
  return {
    article_id: 'art-001',
    source: 'prov-sci-tech',
    url: 'https://example.invalid/articles/art-001',
    title: '2026 年度重点研发计划项目申报通知',
    published_at: '2026-12-30 09:00:00',
    published_at_utc: '2026-12-30T01:00:00Z',
    content_length: 1200,
    category: 'project_application',
    category_confidence: 0.9,
    category_engine: 'llm',
    industry: 'next_gen_it',
    industry_confidence: 0.8,
    industry_engine: 'llm',
    tag_engine: 'llm',
    extract_engine: 'llm',
    analyzed_at: '2026-12-30T02:00:00Z',
    body: null,
    tags: [],
    relevance: 0.5,
    relevance_score: 0.5,
    relevance_engine: 'value-v2',
    relevance_reason: null,
    value_score: 0.88,
    value_band: 'high',
    category_fit: 0.9,
    score_version: 'value-v2',
    ...overrides,
  }
}

export function articleItems(
  count: number,
  overrides: Partial<ArticleListItem> = {},
): ArticleListItem[] {
  return Array.from({ length: count }, (_, index) =>
    articleItem({
      article_id: `art-${String(index + 1).padStart(3, '0')}`,
      title: `合成公告标题 ${index + 1}`,
      ...overrides,
    }),
  )
}

export function listMeta(
  total: number,
  limit = 10,
  offset = 0,
  sort: ArticleSort = 'published_desc',
  undatedExcluded = 0,
): { total: number; limit: number; offset: number; sort: ArticleSort; undated_excluded: number } {
  return { total, limit, offset, sort, undated_excluded: undatedExcluded }
}

export function searchItem(overrides: Partial<SearchItem> = {}): SearchItem {
  return {
    article_id: 'art-001',
    source: 'prov-sci-tech',
    url: 'https://example.invalid/articles/art-001',
    title: '2026 年度项目申报通知',
    published_at: '2026-12-20 09:30:00',
    published_at_utc: '2026-12-20T01:30:00Z',
    content_length: 1200,
    category: 'project_application',
    category_confidence: 0.9,
    industry: 'next_gen_it',
    industry_confidence: 0.8,
    tags: [{ tag: 'policy_release', confidence: 0.9, evidence: '依据原文', engine: 'llm' }],
    relevance: {
      score: 0.9,
      tag_confidence: 0.8,
      title_hits: 2,
      body_hits: 1,
      matched_tags: ['policy_release'],
      matched_terms: ['项目申报'],
    },
    relevance_score: 0.5,
    relevance_engine: 'value-v2',
    relevance_reason: '高价值：截止 2026-12-31，补贴 50 万',
    value_score: 0.91,
    value_band: 'high',
    category_fit: 0.9,
    score_version: 'value-v2',
    ...overrides,
  }
}

export function searchGroups(
  groupSpecs: { category: string; count: number; items: SearchItem[] }[],
): SearchGroup[] {
  return groupSpecs.map((group) => ({
    category: group.category,
    count: group.count,
    items: group.items,
  }))
}

export function searchPayload(overrides: Partial<SearchPayload> = {}): SearchPayload {
  const items = Array.from({ length: 3 }, (_, index) =>
    searchItem({
      article_id: `search-${index + 1}`,
      title: `项目申报结果 ${index + 1}`,
    }),
  )
  return {
    query: '项目申报',
    matched_tags: ['policy_release'],
    terms: ['项目申报'],
    total: 3,
    count: 3,
    truncated: false,
    total_scope: 'exact',
    undated_excluded: 0,
    sort: 'relevance',
    groups: searchGroups([{ category: 'project_application', count: 3, items }]),
    ...overrides,
  }
}

export function articleDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return {
    article_id: 'art-001',
    source: 'prov-sci-tech',
    url: 'https://example.invalid/articles/art-001',
    title: '2026 年度重点研发计划项目申报通知',
    published_at: '2026-12-20 09:30:00',
    published_at_utc: '2026-12-20T01:30:00Z',
    content_length: 1234,
    body: '申报正文第一段。\n\n申报正文第二段。',
    body_html: '<h2>申报条件</h2><p>申报正文第一段。</p><h3>材料清单</h3><p>申报正文第二段。</p>',
    is_favorite: false,
    category: 'project_application',
    category_confidence: 0.92,
    category_engine: 'llm',
    tag_engine: 'llm',
    extract_engine: 'llm',
    relevance_score: 0.5,
    relevance_engine: 'value-v2',
    relevance_reason: '高价值理由：补贴额度明确',
    value_score: 0.9,
    value_band: 'high',
    category_fit: 0.9,
    score_version: 'value-v2',
    value_dimensions: null,
    value_evidence: null,
    analyzed_at: '2026-12-20T02:00:00Z',
    tags: [],
    extractions: {},
    ...overrides,
  }
}

export function extractionField(
  value: unknown,
  overrides: Partial<ExtractionField> = {},
): ExtractionField {
  return {
    value,
    raw_text: typeof value === 'string' ? value : null,
    confidence: 0.9,
    verified: true,
    ...overrides,
  }
}

export function checklist(
  articleId = 'art-001',
  overrides: Partial<ArticleChecklist> = {},
): ArticleChecklist {
  return {
    article_id: articleId,
    title: '2026 年度重点研发计划项目申报通知',
    url: 'https://example.invalid/articles/art-001',
    engine: 'composite',
    generated_at: '2026-12-21T03:00:00Z',
    items: [
      {
        text: '准备营业执照复印件并加盖公章',
        basis: 'excerpt',
        source_text: '申报材料包含营业执照复印件',
        verified: true,
      },
      {
        text: '登录申报系统填写项目基本信息',
        basis: 'suggested',
        verified: false,
      },
    ],
    ...overrides,
  }
}

export function checklistItem(overrides: Partial<ChecklistItem> = {}): ChecklistItem {
  return {
    text: '准备申报材料',
    basis: 'suggested',
    verified: false,
    ...overrides,
  }
}

export function recommendationItem(
  overrides: Partial<RecommendationItem> = {},
): RecommendationItem {
  return {
    ...articleItem({ article_id: 'rec-001', title: '推荐公告 1' }),
    relevance: 0.8,
    profile_reason: '匹配关注领域',
    ...overrides,
  }
}

export function todoItem(index: number, overrides: Partial<TodoItem> = {}): TodoItem {
  return {
    article_id: `todo-${index}`,
    title: `待办申报事项 ${index}`,
    source: 'prov-sci-tech',
    url: `https://example.invalid/articles/todo-${index}`,
    published_at: '2026-12-20 09:00:00',
    category: 'project_application',
    category_confidence: 0.9,
    deadline: '2027-01-15 17:00:00',
    deadline_raw: '2027-01-15 17:00:00',
    days_left: index,
    ...overrides,
  }
}

export function notificationItem(
  index: number,
  overrides: Partial<NotificationItem> = {},
): NotificationItem {
  return {
    id: index,
    article_id: `art-${String(index).padStart(3, '0')}`,
    kind: 'new_article',
    title: `新项目申报公告 ${index}`,
    message: `项目申报公告 ${index} 已分析完成`,
    created_at: '2026-12-30T02:00:00Z',
    read_at: null,
    read: false,
    url: 'https://example.invalid/articles/x',
    source: 'prov-sci-tech',
    category: 'project_application',
    published_at: '2026-12-30 09:00:00',
    ...overrides,
  }
}

export function jobFixture(overrides: Partial<Job> = {}): Job {
  return {
    id: 'job-1',
    status: 'queued',
    payload: { type: 'analyze', limit: 10 },
    result: null,
    error: null,
    created_at: '2026-12-30T22:55:00Z',
    started_at: null,
    finished_at: null,
    analysis_run_id: null,
    run_uid: null,
    heartbeat_at: null,
    progress: null,
    attempts: null,
    retry_after_at: null,
    retry_after_seconds: null,
    partial: false,
    degraded: false,
    error_category: null,
    cancel_requested_at: null,
    terminal_reason: null,
    ...overrides,
  }
}

export const ACCOUNT_A_FAVORITES = [
  {
    article_id: 'fav-a1',
    favorited_at: '2026-12-29T01:00:00Z',
    title: '甲账号收藏的公告',
    source: 'prov-sci-tech',
    url: 'https://example.invalid/articles/fav-a1',
    published_at: '2026-12-29 09:00:00',
    published_at_utc: '2026-12-29T01:00:00Z',
    category: 'project_application',
    category_confidence: 0.9,
    content_length: 500,
  },
]
