import { test, expect } from './support/test'
import { readFileSync } from 'node:fs'
import { mockApi, json, errorResponse, contractError } from './support/mock-api'
import { loginAs } from './support/actions'
import {
  USER_A,
  ADMIN,
  articleDetail,
  articleItem,
  listMeta,
  checklist,
  checklistItem,
  extractionField,
  TAGS,
} from './support/data'
import type { ArticleDetail } from '../src/api/article'

const DETAIL = /^\/api\/v1\/articles\/[^/]+$/
const CHECKLIST = /^\/api\/v1\/articles\/[^/]+\/checklist$/
const RELATED = /^\/api\/v1\/articles$/
const FAVORITES = /^\/api\/v1\/me\/favorites/

function projectDetail(overrides: Partial<ArticleDetail> = {}): ArticleDetail {
  return articleDetail({
    extractions: {
      project_application: {
        program_name: extractionField('重点研发计划', { verified: true, confidence: 0.9 }),
        materials: extractionField('营业执照复印件', { verified: false, confidence: 1 }),
      },
    },
    ...overrides,
  })
}

test.describe('F 公告详情与清单', () => {
  test('[F01] 详情首次加载：骨架→头部/正文；请求 id 做 URL 编码', async ({ page }) => {
    const api = await mockApi(page)
    const specialId = 'art/special 01'
    const encoded = 'art%2Fspecial%2001'
    api.onGet(new RegExp(`^/api/v1/articles/${encoded}$`), () => ({
      delayMs: 600,
      ...json(articleDetail({ article_id: specialId, title: '特殊 ID 公告' })),
    }))
    await loginAs(page, USER_A, `/article/${encoded}`)
    await expect(page.locator('.skeleton')).toBeVisible()
    await expect(page.locator('.head__title')).toHaveText('特殊 ID 公告')
    await expect(page.locator('.skeleton')).toHaveCount(0)
    const call = api.last('GET', DETAIL)
    expect(call?.path).toBe(`/api/v1/articles/${encoded}`)
    await expect(page.locator('.head__meta')).toContainText('省科技厅')
    await expect(page.locator('.head__meta')).toContainText('项目申报')
    await expect(page.locator('.head__meta')).toContainText('价值')
    await expect(page.locator('.body--rich')).toContainText('申报正文第一段')
  })

  test('[F02] 文章不存在 40401：错误态、重试按钮、不渲染空白正文', async ({ page }) => {
    const api = await mockApi(page)
    let missing = true
    api.onGet(DETAIL, () =>
      missing
        ? contractError('error-404-article')
        : json(articleDetail({ title: '重试后加载的公告' })),
    )
    await loginAs(page, USER_A, '/article/missing-id')
    await expect(page.locator('.empty__title')).toHaveText('公告加载失败')
    await expect(page.locator('.empty__desc')).toContainText('文章不存在')
    await expect(page.locator('.empty').getByRole('button', { name: '重新加载' })).toBeVisible()
    await expect(page.locator('.body')).toHaveCount(0)
    await expect(page.locator('.head__title')).toHaveCount(0)
    expect(api.count('GET', DETAIL)).toBe(1)
    missing = false
    await page.locator('.empty').getByRole('button', { name: '重新加载' }).click()
    await expect(page.locator('.head__title')).toHaveText('重试后加载的公告')
    await expect(page.locator('.empty')).toHaveCount(0)
    expect(api.count('GET', DETAIL)).toBe(2)
  })

  test('[F03] 头部信息：来源中文名、墙钟时间、分类、价值分；UTC 回退', async ({ page }) => {
    const api = await mockApi(page)
    let utcOnly = false
    api.onGet(DETAIL, () =>
      json(
        utcOnly
          ? articleDetail({
              published_at: null,
              published_at_utc: '2026-12-19T16:30:00Z',
              title: 'UTC 回退时间公告',
            })
          : articleDetail(),
      ),
    )
    await loginAs(page, USER_A, '/article/art-001')
    await expect(page.locator('.head__title')).toHaveText('2026 年度重点研发计划项目申报通知')
    const meta = page.locator('.head__meta')
    await expect(meta).toContainText('省科技厅')
    await expect(meta).toContainText('2026-12-20 09:30')
    await expect(meta).toContainText('项目申报')
    await expect(meta).toContainText('约')
    await expect(meta).toContainText('1,234')
    await expect(meta).toContainText('价值')
    await expect(meta).toContainText('90')
    await expect(meta).toContainText('分类置信度')
    await expect(meta).toContainText('92')
    await expect(page.locator('.head__actions')).toContainText('查看原文')
    await expect(page.locator('.head__actions a')).toHaveAttribute(
      'href',
      'https://example.invalid/articles/art-001',
    )
    utcOnly = true
    await page.reload()
    await expect(page.locator('.head__title')).toHaveText('UTC 回退时间公告')
    await expect(page.locator('.head__meta')).toContainText('2026-12-20 00:30')
  })

  test('[F04] 价值口径：value_band 优先，high 才展示 AI 摘要；low 不展示但关键信息仍在', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let variant: 'high' | 'low' = 'high'
    api.onGet(DETAIL, () =>
      json(
        variant === 'high'
          ? projectDetail({
              value_score: 0.62,
              value_band: 'high',
              relevance_reason: '高价值摘要句：截止时间明确',
            })
          : projectDetail({
              value_score: 0.95,
              value_band: 'low',
              relevance_reason: '不应展示的低档摘要',
            }),
      ),
    )
    await loginAs(page, USER_A, '/article/art-001')
    await expect(page.locator('.head__meta')).toContainText('价值')
    await expect(page.locator('.head__meta')).toContainText('62')
    await expect(page.locator('.card__title', { hasText: 'AI 要素摘要' })).toBeVisible()
    await expect(page.getByText('高价值摘要句：截止时间明确')).toBeVisible()
    await expect(page.locator('.card__title', { hasText: '关键信息' })).toBeVisible()
    variant = 'low'
    await page.reload()
    await expect(page.locator('.head__meta')).toContainText('95')
    await expect(page.locator('.score--low')).toHaveCount(1)
    await expect(page.locator('.card__title', { hasText: 'AI 要素摘要' })).toHaveCount(0)
    await expect(page.getByText('不应展示的低档摘要')).toHaveCount(0)
    await expect(page.locator('.card__title', { hasText: '关键信息' })).toBeVisible()
    await expect(page.locator('.field__value').first()).toContainText('重点研发计划')
  })

  test('[F05] 关键信息：按分类字段模板展示；缺失项逐项「未提取到」；核验状态正确', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let mode: 'project' | 'policy' = 'project'
    api.onGet(DETAIL, () =>
      json(
        mode === 'project'
          ? articleDetail({
              extractions: {
                project_application: {
                  program_name: extractionField('重点研发计划', {
                    verified: true,
                    confidence: 0.9,
                  }),
                  issuing_authority: extractionField('省科技厅', {
                    verified: false,
                    confidence: 1,
                  }),
                  deadline: extractionField('', { verified: false, confidence: 0 }),
                },
              },
            })
          : articleDetail({ category: 'industry_policy', extractions: {} }),
      ),
    )
    await loginAs(page, USER_A, '/article/art-001')
    const labels = page.locator('.el-descriptions__label')
    await expect(labels).toHaveText([
      '项目名称',
      '发布单位',
      '申报主体',
      '申报材料',
      '截止日期',
      '截止时间原文',
      '资助额度',
      '重点领域',
      '申报渠道',
      '联系方式',
    ])
    const descriptions = page.locator('.fields')
    await expect(descriptions).toContainText('重点研发计划')
    await expect(descriptions).toContainText('已核验')
    await expect(descriptions).toContainText('90%')
    await expect(descriptions).toContainText('省科技厅')
    await expect(descriptions).toContainText('待核验')
    await expect(descriptions).toContainText('100%')
    await expect(page.locator('.field__empty')).toHaveCount(8)
    await expect(page.locator('.fields')).toContainText('未提取到')
    mode = 'policy'
    await page.reload()
    await expect(page.locator('.el-descriptions__label')).toHaveText([
      '政策名称',
      '发布单位',
      '文号',
      '政策类型',
      '施行日期',
      '有效期',
      '适用范围',
      '主要举措',
      '涉及行业',
    ])
    await expect(page.locator('.field__empty')).toHaveCount(9)
  })

  test('[F06] 长字段：摘要截断且完整值在 title；页面不横向溢出', async ({ page }) => {
    const api = await mockApi(page)
    const longValue = `申报材料说明${'很长的字段内容'.repeat(40)}结束标记`
    api.onGet(DETAIL, () =>
      json(
        articleDetail({
          extractions: {
            project_application: {
              materials: extractionField(longValue, { verified: true, confidence: 0.95 }),
            },
          },
        }),
      ),
    )
    await loginAs(page, USER_A, '/article/art-001')
    const truncated = page.locator('.field__truncated')
    await expect(truncated).toHaveCount(1)
    const info = await truncated.evaluate((el) => ({
      text: el.textContent ?? '',
      title: el.getAttribute('title') ?? '',
    }))
    expect(info.text).toContain('…')
    expect(info.text.indexOf('…')).toBeLessThanOrEqual(121)
    expect(info.title).toBe(longValue)
    expect(info.title.length).toBeGreaterThan(150)
    const overflow = await page.evaluate(
      () =>
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
        window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
  })

  test('[F07] 正文渲染：优先 body_html、生成目录锚点，TOC 点击滚动定位', async ({ page }) => {
    const api = await mockApi(page)
    const html = [
      '<h2>申报条件</h2><p>条件内容</p>',
      '<h3>材料清单</h3><p>材料内容</p>',
      '<h2>联系方式</h2><p>联系内容</p>',
      '<div style="height: 1400px">占位</div>',
    ].join('')
    api.onGet(DETAIL, () => json(articleDetail({ body_html: html })))
    await loginAs(page, USER_A, '/article/art-001')
    const toc = page.locator('.toc')
    await expect(toc).toBeVisible()
    await expect(toc.locator('.toc__item')).toHaveText(['申报条件', '材料清单', '联系方式'])
    const headings = page.locator('.body--rich h2, .body--rich h3')
    await expect(headings).toHaveCount(3)
    await expect(headings.nth(0)).toHaveAttribute('id', 'section-1')
    await expect(headings.nth(2)).toHaveAttribute('id', 'section-3')
    await toc.getByRole('button', { name: '联系方式' }).click()
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const el = document.getElementById('section-3')
            if (!el) return 9999
            return Math.round(el.getBoundingClientRect().top)
          }),
        { timeout: 6000 },
      )
      .toBeLessThan(300)
    const scrolled = await page.evaluate(() => window.scrollY)
    expect(scrolled).toBeGreaterThan(0)
  })

  test('[F08] 正文回退与安全：无 body_html 时 MarkdownIt 转义 HTML，脚本/事件属性不执行', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const body = [
      '<img src=x onerror="window.__xss=1">',
      '<script>window.__xss=2</script>',
      '**加粗文本** 与 [链接](https://example.invalid/safe)',
    ].join('\n\n')
    api.onGet(DETAIL, () => json(articleDetail({ body_html: null, body })))
    await loginAs(page, USER_A, '/article/art-001')
    await expect(page.locator('.body--rich')).toBeVisible()
    await expect(page.locator('.body--rich img')).toHaveCount(0)
    await expect(page.locator('.body--rich script')).toHaveCount(0)
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined()
    await expect(page.locator('.body--rich strong')).toHaveText('加粗文本')
    await expect(page.locator('.body--rich a')).toHaveText('链接')
    await expect(page.locator('.body--rich')).toContainText('<img')
    await expect(page.locator('.body--rich')).toContainText('<script>')
  })

  test('[F09] 标签展示：词表中文名、未知标签退 id、置信度；词表失败不影响正文', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let failTags = false
    api.onGet(/^\/api\/v1\/tags$/, () =>
      failTags ? errorResponse(400, '词表暂时不可用') : json(TAGS),
    )
    api.onGet(DETAIL, () =>
      json(
        articleDetail({
          tags: [
            { tag: 'policy_release', confidence: 0.876, evidence: '依据原文片段', engine: 'llm' },
            { tag: 'unknown_tag_xyz', confidence: 0.5, evidence: null, engine: 'llm' },
          ],
        }),
      ),
    )
    await loginAs(page, USER_A, '/article/art-001')
    const tagEls = page.locator('.tags .el-tag')
    await expect(tagEls).toHaveCount(2)
    await expect(tagEls.nth(0)).toContainText('政策发布')
    await expect(tagEls.nth(0)).toContainText('88%')
    await expect(tagEls.nth(0)).toHaveAttribute('title', '依据原文片段')
    await expect(tagEls.nth(1)).toContainText('unknown_tag_xyz')
    await expect(tagEls.nth(1)).toContainText('50%')
    failTags = true
    await page.reload()
    await expect(page.locator('.body--rich')).toContainText('申报正文第一段')
    await expect(page.locator('.tags .el-tag').nth(0)).toContainText('policy_release')
    await expect(page.locator('.tags .el-tag').nth(0)).toContainText('88%')
  })

  test('[F10] 相关公告：同分类 limit=6 排除自身取 5；无分类不请求；失败可局部重试', async ({ page }) => {
    const api = await mockApi(page)
    let category: string | null = 'project_application'
    let relatedFail = false
    api.onGet(/^\/api\/v1\/tags$/, () => json(TAGS))
    api.onGet(DETAIL, () => json(articleDetail({ category })))
    api.onGet(RELATED, () => {
      if (relatedFail) return errorResponse(400, '相关公告异常')
      const items = [
        articleItem({ article_id: 'art-001', title: '自身文章' }),
        ...Array.from({ length: 6 }, (_, index) =>
          articleItem({ article_id: `rel-${index + 1}`, title: `相关公告 ${index + 1}` }),
        ),
      ]
      return json(items, listMeta(items.length, 6, 0))
    })
    await loginAs(page, USER_A, '/article/art-001')
    await expect(page.locator('.related .card')).toHaveCount(5)
    expect(api.last('GET', RELATED)?.query.category).toEqual(['project_application'])
    expect(api.last('GET', RELATED)?.query.limit).toEqual(['6'])
    expect(api.last('GET', RELATED)?.query.sort).toEqual(['published_desc'])
    await expect(page.locator('.related .card__title')).toHaveText([
      '相关公告 1',
      '相关公告 2',
      '相关公告 3',
      '相关公告 4',
      '相关公告 5',
    ])
    await expect(page.getByText('自身文章')).toHaveCount(0)
    const relatedCallCount = api.count('GET', RELATED)
    expect(relatedCallCount).toBe(1)
    category = null
    await page.reload()
    await expect(page.locator('.head__title')).toBeVisible()
    await page.waitForTimeout(250)
    expect(api.count('GET', RELATED)).toBe(relatedCallCount)
    await expect(page.locator('.related')).toHaveCount(0)
    category = 'project_application'
    relatedFail = true
    await page.reload()
    await expect(page.locator('.head__title')).toBeVisible()
    await expect(page.locator('.body--rich')).toBeVisible()
    await expect(page.locator('.related__error')).toContainText('同分类公告加载失败')
    await expect(page.locator('.related__retry')).toBeVisible()
    await expect(page.locator('.el-alert')).toHaveCount(0)
    // 局部重试只重发相关公告请求，恢复后正常渲染
    relatedFail = false
    await page.locator('.related__retry').click()
    await expect(page.locator('.related .card')).toHaveCount(5)
    await expect(page.locator('.related__error')).toHaveCount(0)
  })

  test('[F11] 收藏：初始状态、POST/DELETE、成功更新、快速重复点击防抖', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(DETAIL, () => json(articleDetail({ is_favorite: false })))
    api.onPost(FAVORITES, () => ({ delayMs: 450, status: 204, body: undefined }))
    api.on('DELETE', /^\/api\/v1\/me\/favorites\/art-001$/, () =>
      json({ article_id: 'art-001', favorite: false, removed: true }),
    )
    await loginAs(page, USER_A, '/article/art-001')
    const button = page.locator('.head__actions .btn')
    await expect(button).toContainText('收藏')
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await button.click()
    await button.dispatchEvent('click')
    await expect(button).toContainText('已收藏')
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(api.count('POST', /^\/api\/v1\/me\/favorites$/)).toBe(1)
    expect(api.last('POST', /^\/api\/v1\/me\/favorites$/)?.body).toEqual({
      article_id: 'art-001',
    })
    const delBefore = api.count('DELETE')
    await button.click()
    await expect(button).toContainText('收藏')
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    await expect.poll(() => api.count('DELETE')).toBe(delBefore + 1)
    expect(api.last('DELETE')?.path).toBe('/api/v1/me/favorites/art-001')
  })

  test('[F12] 收藏失败：内联错误提示、不错误翻转状态、再次点击可重试', async ({ page }) => {
    const api = await mockApi(page)
    let fail = true
    api.onGet(DETAIL, () => json(articleDetail({ is_favorite: false })))
    api.onPost(FAVORITES, () =>
      fail
        ? errorResponse(503, '收藏服务暂不可用', { code: 50301 })
        : { status: 204, body: undefined },
    )
    await loginAs(page, USER_A, '/article/art-001')
    const button = page.locator('.head__actions .btn')
    await button.click()
    await expect(page.locator('.card__error[role="alert"]')).toContainText('收藏服务暂不可用')
    await expect(button).toContainText('收藏')
    await expect(button).not.toContainText('已收藏')
    await expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(api.count('POST', FAVORITES)).toBe(1)
    fail = false
    await button.click()
    await expect(button).toContainText('已收藏')
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.card__error')).toHaveCount(0)
    expect(api.count('POST', FAVORITES)).toBe(2)
  })

  test('[F13] 清单适用性：仅项目申报 GET；非项目不请求且不显示区块', async ({ page }) => {
    const api = await mockApi(page)
    let category = 'project_application'
    let extractions = projectDetail().extractions
    api.onGet(DETAIL, () => json(articleDetail({ category, extractions })))
    await loginAs(page, USER_A, '/article/art-001')
    await expect(page.locator('.card__title', { hasText: '申报准备清单' })).toBeVisible()
    await expect.poll(() => api.count('GET', CHECKLIST)).toBe(1)
    await expect(
      page.getByText('该公告已抽取到申报要素，可由管理员生成申报准备清单。'),
    ).toBeVisible()
    category = 'industry_policy'
    extractions = {}
    await page.reload()
    await expect(page.locator('.head__title')).toBeVisible()
    await expect(page.locator('.body--rich')).toBeVisible()
    await expect(page.locator('.card__title', { hasText: '申报准备清单' })).toHaveCount(0)
    await page.waitForTimeout(250)
    expect(api.count('GET', CHECKLIST)).toBe(1)
  })

  test('[F14] 清单 404：仅 checklist_not_found 视为无清单；40401/裸 404 按错误展示', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let mode: 'not-found' | 'article-missing' | 'bare-404' = 'not-found'
    api.onGet(DETAIL, () => json(projectDetail()))
    api.onGet(CHECKLIST, () => {
      if (mode === 'not-found') return contractError('error-404-checklist')
      if (mode === 'article-missing') return contractError('error-404-article')
      return errorResponse(404, '接口或数据不存在', { code: 40400 })
    })
    await loginAs(page, USER_A, '/article/art-001')
    await expect.poll(() => api.count('GET', CHECKLIST)).toBe(1)
    await expect(page.locator('.card__title', { hasText: '申报准备清单' })).toBeVisible()
    await expect(page.locator('.card__error')).toHaveCount(0)
    await expect(
      page.getByText('该公告已抽取到申报要素，可由管理员生成申报准备清单。'),
    ).toBeVisible()
    mode = 'article-missing'
    await page.reload()
    await expect(page.locator('.card__error[role="alert"]')).toContainText('文章不存在')
    await expect(page.locator('.body--rich')).toContainText('申报正文第一段')
    mode = 'bare-404'
    await page.reload()
    await expect(page.locator('.card__error[role="alert"]')).toContainText('接口或数据不存在')
    await expect(page.locator('.body--rich')).toContainText('申报正文第一段')
  })

  test('[F15] 清单生成/重新生成：管理员 force=false/true；普通用户只读；空清单可重新生成', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let existing: ReturnType<typeof checklist> | null = null
    let postForce = false
    api.onGet(DETAIL, () => json(projectDetail()))
    api.onGet(CHECKLIST, () => (existing ? json(existing) : contractError('error-404-checklist')))
    api.onPost(CHECKLIST, (call) => {
      postForce = Boolean((call.body as { force?: boolean } | null)?.force)
      return json(
        checklist('art-001', {
          items: [checklistItem({ text: postForce ? '重新生成的清单项' : '首次生成的清单项' })],
        }),
      )
    })
    await loginAs(page, ADMIN, '/article/art-001')
    const card = page.locator('.card', { hasText: '申报准备清单' })
    await card.getByRole('button', { name: '生成申报清单' }).click()
    await expect.poll(() => api.count('POST', CHECKLIST)).toBe(1)
    expect(postForce).toBe(false)
    expect(api.last('POST', CHECKLIST)?.body).toEqual({ force: false })
    await expect(card).toContainText('首次生成的清单项')
    await expect(card.getByRole('button', { name: '重新生成' })).toBeVisible()
    // Existing checklist: regenerate must send force=true and replace items.
    existing = checklist('art-001', { items: [checklistItem({ text: '已有清单项' })] })
    await page.reload()
    await expect(card).toContainText('已有清单项')
    await card.getByRole('button', { name: '重新生成' }).click()
    await expect.poll(() => api.count('POST', CHECKLIST)).toBe(2)
    expect(postForce).toBe(true)
    await expect(card).toContainText('重新生成的清单项')
    await expect(card).not.toContainText('已有清单项')
    // Regular user: read-only checklist actions.
    await loginAs(page, USER_A, '/article/art-001')
    await expect(card).toContainText('已有清单项')
    await expect(card.getByRole('button', { name: '重新生成' })).toHaveCount(0)
    await expect(card.getByRole('button', { name: '下载清单' })).toBeVisible()
    await expect(card.getByRole('button', { name: '弹窗查看' })).toBeVisible()
    // Empty existing checklist: admin can regenerate with force=true.
    existing = checklist('art-001', { items: [] })
    await loginAs(page, ADMIN, '/article/art-001')
    await expect(card).toContainText('该公告的申报清单为空')
    await expect(card.getByRole('button', { name: '重新生成' })).toBeVisible()
    await card.getByRole('button', { name: '重新生成' }).click()
    await expect.poll(() => api.count('POST', CHECKLIST)).toBe(3)
    await expect(card).toContainText('重新生成的清单项')
  })

  test('[F16] 清单生成防重：连点只发一次；切换文章丢弃旧响应；迟到初始 GET 不清新清单', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let postDelay = 600
    let getDelay = 0
    api.onGet(new RegExp('^/api/v1/articles/art-10[0-9]$'), (call) => {
      const id = call.path.split('/').pop() ?? 'art-100'
      return json(
        projectDetail({
          article_id: id,
          title: id === 'art-101' ? '第二篇文章' : `文章 ${id}`,
        }),
      )
    })
    api.onGet(/^\/api\/v1\/articles\/art-100\/checklist$/, () => ({
      ...(getDelay ? { delayMs: getDelay } : {}),
      ...(getDelay
        ? contractError('error-404-checklist')
        : json(checklist('art-100', { items: [checklistItem({ text: '已有清单项' })] }))),
    }))
    api.onGet(/^\/api\/v1\/articles\/art-101\/checklist$/, () =>
      contractError('error-404-checklist'),
    )
    api.onGet(/^\/api\/v1\/articles\/art-102\/checklist$/, () => ({
      delayMs: 800,
      ...contractError('error-404-checklist'),
    }))
    api.onPost(/^\/api\/v1\/articles\/art-100\/checklist$/, (_call) => ({
      delayMs: postDelay,
      ...json(
        checklist('art-100', {
          items: [checklistItem({ text: postDelay >= 800 ? '旧文章生成清单' : '去重后的清单项' })],
        }),
      ),
    }))
    api.onPost(/^\/api\/v1\/articles\/art-102\/checklist$/, () =>
      json(checklist('art-102', { items: [checklistItem({ text: '新生成的清单项' })] })),
    )
    api.onGet(RELATED, () =>
      json(
        [
          articleItem({
            article_id: 'art-101',
            title: '第二篇文章',
            category: 'project_application',
          }),
        ],
        listMeta(1, 6, 0),
      ),
    )
    await loginAs(page, ADMIN, '/article/art-100')
    const card = page.locator('.card', { hasText: '申报准备清单' })
    await expect(card).toContainText('已有清单项')
    // Double click: only one POST.
    const regen = card.getByRole('button', { name: '重新生成' })
    await regen.click()
    await regen.dispatchEvent('click')
    await expect.poll(() => api.count('POST', /^\/api\/v1\/articles\/art-100\/checklist$/)).toBe(1)
    await expect(card).toContainText('去重后的清单项')
    await page.waitForTimeout(500)
    expect(api.count('POST', /^\/api\/v1\/articles\/art-100\/checklist$/)).toBe(1)
    // Switch article while regeneration is in flight: old response must be discarded.
    postDelay = 900
    await page.reload()
    await expect(card).toContainText('已有清单项')
    await card.getByRole('button', { name: '重新生成' }).click()
    await expect.poll(() => api.count('POST', /^\/api\/v1\/articles\/art-100\/checklist$/)).toBe(2)
    await page.locator('.related .card__link').first().click()
    await page.waitForURL((url) => url.pathname === '/article/art-101')
    await expect(page.locator('.head__title')).toHaveText('第二篇文章')
    await page.waitForTimeout(1100)
    await expect(page.locator('.head__title')).toHaveText('第二篇文章')
    await expect(page.getByText('旧文章生成清单')).toHaveCount(0)
    // Late initial GET 404 must not clear a checklist generated in the meantime.
    getDelay = 800
    await loginAs(page, ADMIN, '/article/art-102')
    await expect(page.locator('.head__title')).toHaveText('文章 art-102')
    const card102 = page.locator('.card', { hasText: '申报准备清单' })
    await card102.getByRole('button', { name: '生成申报清单' }).click()
    await expect(card102).toContainText('新生成的清单项')
    await page.waitForTimeout(1000)
    await expect(card102).toContainText('新生成的清单项')
    await expect(page.locator('.card__error')).toHaveCount(0)
  })

  test('[F17] 清单生成失败：卡片内联错误、页面不回退、可再次操作；409/503 消息可读', async ({
    page,
  }) => {
    const api = await mockApi(page)
    let attempt = 0
    api.onGet(DETAIL, () => json(projectDetail()))
    api.onGet(CHECKLIST, () => contractError('error-404-checklist'))
    api.onPost(CHECKLIST, () => {
      attempt += 1
      if (attempt === 1) return contractError('error-409-lock')
      return errorResponse(503, '模型服务暂不可用，请稍后重试', { code: 50301 })
    })
    await loginAs(page, ADMIN, '/article/art-001')
    const card = page.locator('.card', { hasText: '申报准备清单' })
    const button = card.getByRole('button', { name: '生成申报清单' })
    await button.click()
    await expect(card.locator('.card__error[role="alert"]')).toContainText(
      '清单正在生成，请稍后重试',
    )
    await expect(page.locator('.head__title')).toBeVisible()
    await expect(page.locator('.body--rich')).toContainText('申报正文第一段')
    await expect(button).toBeEnabled()
    await button.click()
    await expect(card.locator('.card__error[role="alert"]')).toContainText('模型服务暂不可用')
    expect(api.count('POST', CHECKLIST)).toBe(2)
    await expect(page.locator('.body--rich')).toContainText('申报正文第一段')
    await expect(button).toBeEnabled()
  })

  test('[F18] 清单弹窗/下载：弹窗展示条目/依据/未核验提示；下载 txt 内容完整', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(DETAIL, () => json(projectDetail()))
    api.onGet(CHECKLIST, () =>
      json(
        checklist('art-001', {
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
        }),
      ),
    )
    await loginAs(page, USER_A, '/article/art-001')
    const card = page.locator('.card', { hasText: '申报准备清单' })
    await expect(card.locator('.checklist__item')).toHaveCount(2)
    await expect(card).toContainText('原文依据')
    await expect(card).toContainText('建议步骤')
    await expect(card).toContainText('已核验')
    await expect(card).toContainText('待核验')
    await expect(card).toContainText('依据：申报材料包含营业执照复印件')
    await card.getByRole('button', { name: '弹窗查看' }).click()
    const dialog = page.locator('.el-dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('申报准备清单')
    await expect(dialog.locator('.modal__sub')).toHaveText('2026 年度重点研发计划项目申报通知')
    await expect(dialog.locator('.checklist__item')).toHaveCount(2)
    await expect(dialog).toContainText('准备营业执照复印件并加盖公章')
    await expect(dialog).toContainText('登录申报系统填写项目基本信息')
    await expect(dialog).toContainText('待核验')
    await dialog.locator('.modal__close').click()
    await expect(page.locator('.el-dialog')).toHaveCount(0, { timeout: 5000 })
    await card.getByRole('button', { name: '弹窗查看' }).click()
    await expect(dialog).toBeVisible()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('button', { name: '下载清单' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('申报准备清单-art-001.txt')
    const path = await download.path()
    expect(path).toBeTruthy()
    const content = readFileSync(path as string, 'utf8')
    expect(content).toContain('2026 年度重点研发计划项目申报通知')
    expect(content).toContain('来源：省科技厅')
    expect(content).toContain('原文：https://example.invalid/articles/art-001')
    expect(content).toContain('1. 准备营业执照复印件并加盖公章')
    expect(content).toContain('2. 登录申报系统填写项目基本信息')
  })
})
