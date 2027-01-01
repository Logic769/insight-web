import { test, expect } from './support/test'
import { mockApi, json, errorResponse } from './support/mock-api'
import { loginAs, expectPageHasNoHorizontalOverflow } from './support/actions'
import {
  USER_A,
  ADMIN,
  ACCOUNT_A_FAVORITES,
  articleDetail,
  articleItems,
  notificationItem,
  searchItem,
  searchPayload,
  tokenForUser,
} from './support/data'

const DETAIL = /^\/api\/v1\/articles\/[^/]+$/
const FAVORITES = /^\/api\/v1\/me\/favorites$/
const PREFERENCES = /^\/api\/v1\/me\/preferences$/

test.describe('独立静态审查修复：M1-M8 / n2', () => {
  test('[M1] 未登录访问公开 /403：不挂载 AppNav、不请求通知、不被踢去登录页', async ({ page }) => {
    const api = await mockApi(page)
    await page.goto('/403')
    await expect(page.locator('h1')).toContainText('403')
    await expect(page.locator('.shell')).toHaveCount(0)
    await expect(page.locator('.nav')).toHaveCount(0)
    expect(new URL(page.url()).pathname).toBe('/403')
    expect(api.count('GET', /^\/api\/v1\/notifications$/)).toBe(0)
    expect(api.calls('GET', /^\/api\/v1\/notifications$/)).toHaveLength(0)
  })

  test('[n2] 404 使用 h1 标题', async ({ page }) => {
    await mockApi(page)
    await loginAs(page, USER_A, '/not-exist-page')
    await expect(page.locator('h1')).toHaveText('404')
  })

  test('[n2] 直达 403 的返回按钮无站内历史时回退首页', async ({ page }) => {
    await mockApi(page)
    await page.addInitScript(
      (session) => {
        localStorage.setItem('insight-web.auth.token', session.token)
        localStorage.setItem('insight-web.auth.user', JSON.stringify(session.user))
      },
      { token: tokenForUser(USER_A), user: USER_A },
    )
    await page.goto('/403')
    await expect(page.locator('h1')).toContainText('403')
    await page.getByRole('button', { name: '返回上一页' }).click()
    await expect.poll(() => new URL(page.url()).pathname).toBe('/')
  })

  test('[M2] Profile tab 与 URL 双向同步、保留其它 query、非法值回退', async ({ page }) => {
    await mockApi(page)
    await loginAs(page, USER_A, '/profile?tab=history&from=mail')
    await expect(page.locator('.el-tabs__item.is-active')).toContainText('浏览历史')
    await page.locator('.el-tabs__item').filter({ hasText: '个性化设置' }).click()
    await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('settings')
    expect(new URL(page.url()).searchParams.get('from')).toBe('mail')
    await expect(page.locator('.settings__group').first()).toBeVisible()

    await page.goto('/profile?tab=bogus&from=mail')
    await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('favorites')
    expect(new URL(page.url()).searchParams.get('from')).toBe('mail')
    await expect(page.locator('.el-tabs__item.is-active')).toContainText('我的收藏')
  })

  test('[M7] 偏好读取失败隐藏表单/保存入口，只能重试，重试成功后恢复', async ({ page }) => {
    const api = await mockApi(page)
    let fail = true
    api.onGet(PREFERENCES, () =>
      fail
        ? errorResponse(400, '偏好服务不可用')
        : json({ industries: [], push_enabled: true, digest_time: '09:00' }),
    )
    await loginAs(page, USER_A, '/profile?tab=settings')
    await expect(page.locator('.panel').getByText('读取设置失败')).toBeVisible()
    await expect(page.locator('.settings__checks')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '重试读取设置' })).toBeVisible()
    await expect(page.getByRole('button', { name: '保存设置' })).toHaveCount(0)
    expect(api.count('PUT', PREFERENCES)).toBe(0)

    fail = false
    await page.getByRole('button', { name: '重试读取设置' }).click()
    await expect(page.locator('.settings__checks')).toBeVisible()
    await expect(page.getByRole('button', { name: '保存设置' })).toBeVisible()
  })

  test('[M8] 恶意 body_html 经前端二次净化：脚本/事件属性/javascript: 链接均被移除', async ({
    page,
  }) => {
    const api = await mockApi(page)
    api.onGet(DETAIL, () =>
      json(
        articleDetail({
          article_id: 'art-xss',
          body_html:
            '<h2>安全正文</h2><p onclick="window.__xss = 1">第一段</p><script>window.__xss = 2</script><img src="/safe.png" onerror="window.__xss = 3"><a href="javascript:window.__xss = 4">恶意链接</a>',
        }),
      ),
    )
    await loginAs(page, USER_A, '/article/art-xss')
    const body = page.locator('.body--rich')
    await expect(body).toContainText('安全正文')
    await expect(body.locator('script')).toHaveCount(0)
    const html = await body.innerHTML()
    expect(html).not.toMatch(/onclick|onerror|javascript:/i)
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined()
  })

  test('[M3] 文章目录跳转避开 sticky 顶栏并遵守 prefers-reduced-motion', async ({ page }) => {
    const api = await mockApi(page)
    const sections = Array.from(
      { length: 8 },
      (_, index) => `<h2>第 ${index + 1} 节</h2><p>${'很长的正文内容。'.repeat(80)}</p>`,
    ).join('')
    api.onGet(DETAIL, () => json(articleDetail({ article_id: 'art-long', body_html: sections })))
    await loginAs(page, USER_A, '/article/art-long')
    await expect(page.locator('.toc__item')).toHaveCount(8)
    const navHeight = await page.locator('.nav').evaluate((el) => el.getBoundingClientRect().height)
    const marginTop = await page
      .locator('.body--rich h2')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).scrollMarginTop))
    expect(marginTop).toBeGreaterThanOrEqual(navHeight + 8)

    await page.locator('.toc__item').nth(4).click()
    await expect
      .poll(async () => {
        const heading = await page.locator('#section-5').boundingBox()
        const nav = await page.locator('.nav').boundingBox()
        if (!heading || !nav) return -999
        return Math.round(heading.y - (nav.y + nav.height))
      })
      .toBeGreaterThanOrEqual(-1)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => {
      const state = window as unknown as { __scrollArgs?: unknown[] }
      state.__scrollArgs = []
      const proto = Element.prototype as unknown as {
        scrollIntoView: (...args: unknown[]) => void
      }
      const original = proto.scrollIntoView
      proto.scrollIntoView = function (this: Element, ...args: unknown[]) {
        state.__scrollArgs?.push(args[0])
        return original.apply(this, args)
      }
    })
    await page.locator('.toc__item').nth(1).click()
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __scrollArgs?: Array<{ behavior?: string }> }).__scrollArgs?.at(
              -1,
            )?.behavior,
        ),
      )
      .toBe('auto')

    await page.setViewportSize({ width: 390, height: 844 })
    const mobileNavHeight = await page
      .locator('.nav')
      .evaluate((el) => el.getBoundingClientRect().height)
    const mobileMargin = await page
      .locator('.body--rich h2')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).scrollMarginTop))
    expect(mobileMargin).toBeGreaterThanOrEqual(mobileNavHeight + 8)
  })

  test('[M5] 移动端 Profile 工具栏换行、按钮全宽且不产生横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const api = await mockApi(page)
    api.onGet(FAVORITES, () =>
      json(ACCOUNT_A_FAVORITES, { total: 1, count: 1, limit: 20, offset: 0 }),
    )
    await loginAs(page, USER_A, '/profile')
    const toolbar = page.locator('.panel__toolbar')
    await expect(toolbar).toBeVisible()
    await expect.poll(() => toolbar.evaluate((el) => getComputedStyle(el).flexWrap)).toBe('wrap')
    const toolbarBox = await toolbar.boundingBox()
    const buttonBox = await toolbar.locator('.el-button').first().boundingBox()
    expect(toolbarBox).toBeTruthy()
    expect(buttonBox).toBeTruthy()
    expect(buttonBox!.width).toBeGreaterThanOrEqual(toolbarBox!.width - 2)
    expect(await expectPageHasNoHorizontalOverflow(page)).toBeLessThanOrEqual(1)
  })

  test('[M6] 移动端正文长 URL 换行、宽表内部滚动且页面不横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const api = await mockApi(page)
    const longUrl = 'https://example.invalid/' + 'very-long-segment-'.repeat(24)
    const cells = Array.from({ length: 8 }, (_, index) => `<th>列${index + 1}</th>`).join('')
    const values = Array.from({ length: 8 }, () => `<td>${'内容'.repeat(12)}</td>`).join('')
    const table = `<table><thead><tr>${cells}</tr></thead><tbody><tr>${values}</tr></tbody></table>`
    api.onGet(DETAIL, () =>
      json(
        articleDetail({
          article_id: 'art-overflow',
          body_html: `<h2>宽表与长链接</h2><p><a href="${longUrl}">${longUrl}</a></p>${table}`,
        }),
      ),
    )
    await loginAs(page, USER_A, '/article/art-overflow')
    const body = page.locator('.body--rich')
    await expect(body).toBeVisible()
    expect(await body.evaluate((el) => getComputedStyle(el).overflowWrap)).toBe('anywhere')
    expect(await body.locator('table').evaluate((el) => getComputedStyle(el).overflowX)).toBe(
      'auto',
    )
    const bodyBox = await body.boundingBox()
    const linkBox = await body.locator('a').boundingBox()
    expect(bodyBox).toBeTruthy()
    expect(linkBox).toBeTruthy()
    expect(linkBox!.width).toBeLessThanOrEqual(bodyBox!.width + 1)
    expect(await expectPageHasNoHorizontalOverflow(page)).toBeLessThanOrEqual(1)
  })

  test('[DEF-01] 搜索加载中再次回车提交新关键词：取消旧请求且 URL/结果 latest-wins', async ({
    page,
  }) => {
    const api = await mockApi(page)
    const SEARCH = /^\/api\/v1\/search$/
    api.onGet(SEARCH, (call) => {
      const q = call.query.get('q') ?? ''
      const payload = searchPayload({
        query: q,
        terms: [q],
        matched_tags: [],
        total: 1,
        count: 1,
        groups: [
          {
            category: 'project_application',
            count: 1,
            items: [searchItem({ article_id: 'res-' + q, title: '结果-' + q })],
          },
        ],
      })
      return q === '申报' ? { delayMs: 1200, ...json(payload) } : json(payload)
    })
    await loginAs(page, USER_A, '/search')
    const input = page.locator('#search-input')
    await input.fill('申报')
    await input.press('Enter')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(1)
    const submit = page.locator('.searchbox__submit')
    await expect(submit).toHaveAttribute('aria-busy', 'true')
    await expect(submit).not.toBeDisabled()
    await input.fill('资金补贴')
    await input.press('Enter')
    await expect.poll(() => api.count('GET', SEARCH)).toBe(2)
    expect(api.last('GET', SEARCH)?.query.q).toEqual(['资金补贴'])
    await expect.poll(() => new URL(page.url()).searchParams.get('q')).toBe('资金补贴')
    await expect(page.locator('.search')).toHaveAttribute('data-state', 'loaded')
    await expect(page.locator('.card__title').first()).toContainText('资金补贴')
    await page.waitForTimeout(1400)
    await expect(page.locator('.card__title').first()).toContainText('资金补贴')
    expect(new URL(page.url()).searchParams.get('q')).toBe('资金补贴')
  })

  test('[DEF-02] 移动端 390/320 分类分页器所有控件在视口内可见且不溢出', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/articles$/, (call) => {
      const limit = Number(call.query.get('limit') ?? 10)
      const offset = Number(call.query.get('offset') ?? 0)
      const count = Math.min(limit, 10)
      return json(articleItems(count), {
        total: 1029,
        count,
        limit,
        offset,
        sort: call.query.get('sort') ?? 'published_desc',
        undated_excluded: 0,
      })
    })
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await loginAs(page, USER_A, '/category')
      await expect(page.locator('.pager')).toBeVisible()
      const metrics = await page.evaluate(() => {
        const selectors = [
          '.pager .el-pagination__total',
          '.pager .el-pagination__sizes',
          '.pager .el-pagination__sizes .el-select',
          '.pager .btn-prev',
          '.pager .el-pager',
          '.pager .btn-next',
        ]
        return selectors.map((selector) => {
          const el = document.querySelector(selector)
          if (!el) return { selector, missing: true }
          const rect = el.getBoundingClientRect()
          const style = getComputedStyle(el)
          return {
            selector,
            missing: false,
            left: rect.left,
            right: rect.right,
            visible: style.display !== 'none' && style.visibility !== 'hidden',
          }
        })
      })
      for (const metric of metrics) {
        expect(metric.missing, `${width}px missing ${metric.selector}`).toBeFalsy()
        expect(metric.left, `${width}px ${metric.selector} left`).toBeGreaterThanOrEqual(-1)
        expect(metric.right, `${width}px ${metric.selector} right`).toBeLessThanOrEqual(width + 1)
        expect(metric.visible, `${width}px ${metric.selector} visible`).toBe(true)
      }
      await page.locator('.pager .el-pagination__sizes .el-select').click()
      await expect(
        page.locator('.el-select-dropdown:visible .el-select-dropdown__item').first(),
      ).toBeVisible()
      await page.keyboard.press('Escape')
      expect(await expectPageHasNoHorizontalOverflow(page)).toBeLessThanOrEqual(1)
    }
  })

  test('[DEF-03] 未读角标不拦截铃铛点击：点击角标区域可打开通知面板', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/notifications$/, () =>
      json([notificationItem(1)], { total: 1, unread: 1, limit: 10 }),
    )
    await loginAs(page, USER_A, '/')
    const badge = page.locator('.nav__badge')
    await expect(badge).toBeVisible()
    expect(await badge.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none')
    const box = await badge.boundingBox()
    expect(box).toBeTruthy()
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await expect(page.locator('#nav-bell-panel')).toBeVisible()
  })

  test('[DEF-04] 移动端 390px 管理台头部“管理员”徽章不换行且操作区不溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await mockApi(page)
    await loginAs(page, ADMIN, '/admin')
    const badge = page.locator('.admin__head .badge')
    await expect(badge).toHaveText('管理员')
    expect(await badge.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('nowrap')
    const badgeBox = await badge.boundingBox()
    expect(badgeBox).toBeTruthy()
    expect(badgeBox!.height).toBeLessThan(32)
    const actionsBox = await page.locator('.admin__head-actions').boundingBox()
    expect(actionsBox).toBeTruthy()
    expect(actionsBox!.x).toBeGreaterThanOrEqual(0)
    expect(actionsBox!.x + actionsBox!.width).toBeLessThanOrEqual(391)
    expect(await expectPageHasNoHorizontalOverflow(page)).toBeLessThanOrEqual(1)
  })
})
