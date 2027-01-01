import { test, expect } from './support/test'
import { mockApi, json, errorResponse } from './support/mock-api'
import { loginAs, logoutViaNav } from './support/actions'
import { USER_A, ADMIN, articleDetail, notificationItem, searchPayload } from './support/data'

const NOTIFICATIONS = /^\/api\/v1\/notifications$/

test.describe('B 全局导航与外壳', () => {
  test('[B01] 侧栏导航：普通用户 4 项、管理员 5 项，当前路由高亮', async ({ page }) => {
    await mockApi(page)
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.side__link')).toHaveCount(4)
    await expect(page.locator('.side__link')).toHaveText([
      '首页',
      '分类浏览',
      '信息检索',
      '个人中心',
    ])
    await expect(page.locator('.side__link[aria-current="page"]')).toHaveText('首页')
    await page.locator('.side__link', { hasText: '分类浏览' }).click()
    await page.waitForURL((url) => url.pathname === '/category')
    await expect(page.locator('.side__link[aria-current="page"]')).toHaveText('分类浏览')
    await loginAs(page, ADMIN, '/')
    await expect(page.locator('.side__link')).toHaveCount(5)
    await expect(page.locator('.side__link', { hasText: '管理控制台' })).toBeVisible()
    await expect(page.locator('.side__link[aria-current="page"]')).toHaveText('首页')
  })

  test('[B02] 路由段边界：/searchfoo 不点亮检索；/search 点亮 aria-current=page', async ({
    page,
  }) => {
    await mockApi(page)
    await loginAs(page, USER_A, '/search')
    await expect(page.locator('.side__link[aria-current="page"]')).toHaveCount(1)
    await expect(page.locator('.side__link[aria-current="page"]')).toHaveText('信息检索')
    await page.goto('/searchfoo')
    await expect(page.locator('.side__link[aria-current="page"]')).toHaveCount(0)
    await expect(page.getByText('找不到页面').first()).toBeVisible()
  })

  test('[B03] 键盘跳转：首 Tab 出现 skip-link，Enter 焦点落到 main-content', async ({ page }) => {
    await mockApi(page)
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.skip-link')).toHaveCount(1)
    await page.locator('body').press('Tab')
    await expect(page.locator('.skip-link')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.locator('#main-content')).toBeFocused()
  })

  test('[B04] 全局搜索：Enter 跳转 /search?q=；IME composition Enter 不提前提交', async ({
    page,
  }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/search$/, () => json(searchPayload()))
    await loginAs(page, USER_A, '/')
    await page.locator('#global-search').fill('项目申报')
    await page.locator('#global-search').press('Enter')
    await page.waitForURL(
      (url) => url.pathname === '/search' && url.searchParams.get('q') === '项目申报',
    )
    await expect.poll(() => api.count('GET', /^\/api\/v1\/search$/)).toBe(1)
    await page.goto('/')
    await page.locator('#global-search').fill('资金补贴')
    await page.locator('#global-search').dispatchEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 229,
      isComposing: true,
      bubbles: true,
    })
    await page.waitForTimeout(200)
    expect(new URL(page.url()).pathname).toBe('/')
    expect(api.count('GET', /^\/api\/v1\/search$/)).toBe(1)
    await expect(page.locator('#global-search')).toHaveValue('资金补贴')
  })

  test('[B05] 通知铃铛：未读数来自 meta，点击加载列表', async ({ page }) => {
    const api = await mockApi(page)
    const items = [
      notificationItem(1, { title: '通知一' }),
      notificationItem(2, { title: '通知二', read: true }),
    ]
    api.onGet(NOTIFICATIONS, () => json(items, { total: 2, unread: 5, limit: 10 }))
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.nav__badge')).toHaveText('5')
    await page.locator('.nav__bell-btn').click()
    await expect(page.locator('.nav__bell-panel')).toBeVisible()
    await expect(page.locator('.nav__bell-item')).toHaveCount(2)
    await expect(page.locator('.nav__bell-panel')).toContainText('通知一')
    await expect(page.locator('.nav__bell-panel')).toContainText('通知二')
    await expect(page.locator('.nav__bell-empty')).toHaveCount(0)
    expect(api.count('GET', NOTIFICATIONS)).toBeGreaterThanOrEqual(2)
  })

  test('[B06] 通知轮询生命周期：60s 定时、hidden 跳过、回前台立即刷新、卸载清理', async ({
    page,
  }) => {
    const api = await mockApi(page)
    api.onGet(NOTIFICATIONS, () => json([], { total: 0, unread: 0, limit: 10 }))
    await page.clock.install({ time: new Date('2026-12-31T10:00:00+08:00') })
    await loginAs(page, USER_A, '/profile')
    await expect.poll(() => api.count('GET', NOTIFICATIONS)).toBe(1)
    await page.clock.fastForward(60_000)
    await expect.poll(() => api.count('GET', NOTIFICATIONS)).toBe(2)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.fastForward(60_000)
    await page.waitForTimeout(150)
    expect(api.count('GET', NOTIFICATIONS)).toBe(2)
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(() => api.count('GET', NOTIFICATIONS)).toBe(3)
    await logoutViaNav(page)
    await expect(page.locator('.login__title')).toBeVisible()
    const before = api.count('GET', NOTIFICATIONS)
    await page.clock.fastForward(60_000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.waitForTimeout(150)
    expect(api.count('GET', NOTIFICATIONS)).toBe(before)
  })

  test('[B07] 点击未读通知：服务端确认后才已读并跳详情；失败保留未读可重试', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(NOTIFICATIONS, () =>
      json([notificationItem(1, { article_id: 'art-001', title: '待读通知' })], {
        total: 1,
        unread: 1,
        limit: 10,
      }),
    )
    let readAttempts = 0
    api.onPost(/^\/api\/v1\/notifications\/1\/read$/, () => {
      readAttempts += 1
      if (readAttempts === 1) {
        return { delayMs: 300, ...errorResponse(500, '标记已读暂不可用') }
      }
      return {
        delayMs: 150,
        ...json({ id: 1, read: true, read_at: '2026-12-31T10:00:00Z' }),
      }
    })
    api.onGet(/^\/api\/v1\/articles\/art-001$/, () =>
      json(articleDetail({ article_id: 'art-001' })),
    )
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.nav__badge')).toHaveText('1')
    await page.locator('.nav__bell-btn').click()
    await expect(page.locator('.nav__bell-item')).toHaveCount(1)
    await page.locator('.nav__bell-item').click()
    // 第一次标记失败：不跳转、保留未读与角标，并给出可重试提示
    await expect(page.locator('.nav__bell-error')).toContainText('标记已读失败')
    expect(api.count('POST', /^\/api\/v1\/notifications\/1\/read$/)).toBe(1)
    expect(new URL(page.url()).pathname).toBe('/')
    await expect(page.locator('.nav__badge')).toHaveText('1')
    await expect(page.locator('.nav__bell-item')).toHaveClass(/nav__bell-item--unread/)
    // 再次点击：服务端确认已读后才更新并跳转
    await page.locator('.nav__bell-item').click()
    await page.waitForURL((url) => url.pathname === '/article/art-001', { timeout: 5000 })
    expect(api.count('POST', /^\/api\/v1\/notifications\/1\/read$/)).toBe(2)
    await expect(page.locator('.nav__badge')).toHaveCount(0)
    await expect(page.locator('.head__title')).toHaveText('2026 年度重点研发计划项目申报通知')
    expect(new URL(page.url()).pathname).toBe('/article/art-001')
    await expect(page.locator('.head__title')).toBeVisible()
  })

  test('[B08] 全部已读：角标归零、列表全部已读，迟到轮询不冲回角标', async ({ page }) => {
    const api = await mockApi(page)
    let calls = 0
    api.onGet(NOTIFICATIONS, () => {
      calls += 1
      const items = [
        notificationItem(1, { title: '未读一' }),
        notificationItem(2, { title: '未读二' }),
      ]
      if (calls === 2) return { delayMs: 900, ...json(items, { total: 2, unread: 2, limit: 10 }) }
      return json(items, { total: 2, unread: 2, limit: 10 })
    })
    api.onPost(/^\/api\/v1\/notifications\/read-all$/, () => json({ updated: 2, unread: 0 }))
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.nav__badge')).toHaveText('2')
    await page.locator('.nav__bell-btn').click()
    await expect.poll(() => calls).toBe(2)
    await page.locator('.nav__bell-readall').click()
    await expect.poll(() => api.count('POST', /^\/api\/v1\/notifications\/read-all$/)).toBe(1)
    await expect(page.locator('.nav__badge')).toHaveCount(0)
    await page.waitForTimeout(1100)
    await expect(page.locator('.nav__badge')).toHaveCount(0)
    await expect(page.locator('.nav__bell-item--unread')).toHaveCount(0)
    await expect(page.locator('.nav__bell-item')).toHaveCount(2)
  })

  test('[B09] 通知请求竞态：先发后到的旧响应不覆盖新请求', async ({ page }) => {
    const api = await mockApi(page)
    let calls = 0
    api.onGet(NOTIFICATIONS, () => {
      calls += 1
      if (calls === 1) {
        return {
          delayMs: 700,
          ...json([notificationItem(1)], { total: 1, unread: 5, limit: 10 }),
        }
      }
      return json([notificationItem(1, { read: true, read_at: '2026-12-30T03:00:00Z' })], {
        total: 1,
        unread: 1,
        limit: 10,
      })
    })
    await loginAs(page, USER_A, '/')
    await expect.poll(() => calls).toBe(1)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect.poll(() => calls).toBe(2)
    await expect(page.locator('.nav__badge')).toHaveText('1')
    await page.waitForTimeout(900)
    await expect(page.locator('.nav__badge')).toHaveText('1')
  })

  test('[B10] 铃铛交互可访问性：aria-expanded、Esc/外部点击关闭并归还焦点', async ({ page }) => {
    await mockApi(page)
    await loginAs(page, USER_A, '/')
    const bell = page.locator('.nav__bell-btn')
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
    await bell.click()
    await expect(bell).toHaveAttribute('aria-expanded', 'true')
    await expect(page.locator('.nav__bell-panel')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.nav__bell-panel')).toHaveCount(0)
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
    await expect(bell).toBeFocused()
    await bell.click()
    await expect(page.locator('.nav__bell-panel')).toBeVisible()
    await page.locator('.home__title').click()
    await expect(page.locator('.nav__bell-panel')).toHaveCount(0)
    await expect(bell).toHaveAttribute('aria-expanded', 'false')
  })

  test('[B11] 响应式：窄视口导航变底部栏、无横向溢出、键盘可达', async ({ page }) => {
    await mockApi(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await loginAs(page, USER_A, '/search')
    const side = page.locator('.side')
    await expect(side).toBeVisible()
    await expect(side).not.toHaveClass(/side--collapsed/)
    const style = await side.evaluate((el) => {
      const cs = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return {
        position: cs.position,
        bottom: Math.round(rect.bottom),
        width: Math.round(rect.width),
      }
    })
    expect(style.position).toBe('fixed')
    expect(style.bottom).toBe(844)
    expect(style.width).toBe(390)
    await expect(page.locator('.side__toggle')).toBeHidden()
    const firstLink = page.locator('.side__link').first()
    await firstLink.focus()
    await expect(firstLink).toBeFocused()
    const overflow = await page.evaluate(
      () =>
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
        window.innerWidth,
    )
    expect(overflow).toBeLessThanOrEqual(1)
    await page.locator('.filters button', { hasText: '项目申报' }).focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => page.url()).toContain('category=project_application')
  })

  test('[B12] 全局 loading 进度条：并发请求单条、完成归零、卸载不报错', async ({ page }) => {
    const api = await mockApi(page)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    api.onGet(/^\/api\/v1\/articles$/, () => ({
      delayMs: 1500,
      ...json([], { total: 0, limit: 100, offset: 0, sort: 'published_desc', undated_excluded: 0 }),
    }))
    api.onGet(/^\/api\/v1\/recommendations$/, () => ({
      delayMs: 200,
      ...json([], { total: 0, limit: 10, personalized: false }),
    }))
    api.onGet(/^\/api\/v1\/todos$/, () => ({ delayMs: 150, ...json([], { total: 0 }) }))
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.app__progress')).toBeVisible()
    await expect(page.locator('.app__progress')).toHaveCount(1)
    await page.waitForTimeout(450)
    await expect(page.locator('.app__progress')).toBeVisible()
    await expect(page.locator('.app__progress')).toHaveCount(0, { timeout: 5000 })
    // Start another slow home load, then navigate away while requests are in flight.
    api.onGet(/^\/api\/v1\/articles$/, () => ({
      delayMs: 900,
      ...json([], { total: 0, limit: 100, offset: 0, sort: 'published_desc', undated_excluded: 0 }),
    }))
    await page.goto('/')
    await expect(page.locator('.app__progress')).toBeVisible()
    await page.locator('.side__link', { hasText: '信息检索' }).click()
    await page.waitForURL((url) => url.pathname === '/search')
    await expect(page.locator('.app__progress')).toHaveCount(0, { timeout: 5000 })
    await page.waitForTimeout(1100)
    await expect(page.locator('.app__progress')).toHaveCount(0)
    expect(errors).toEqual([])
  })
})
