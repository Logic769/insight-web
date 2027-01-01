import { test, expect } from './support/test'
import { mockApi, json, errorResponse } from './support/mock-api'
import {
  loginAs,
  loginViaForm,
  logoutViaNav,
  STORAGE_KEYS,
  historyKeyFor,
  storageSnapshot,
} from './support/actions'
import { USER_A, USER_B, USER_TEMP, ADMIN, loginData } from './support/data'

const LOGIN = /^\/api\/v1\/auth\/login$/

test.describe('A 登录与会话', () => {
  test('[A01] 普通用户登录成功：保存会话、跳转首页并显示登录态', async ({ page }) => {
    const api = await mockApi(page)
    api.onPost(LOGIN, () => json(loginData(USER_A)))
    await page.goto('/login')
    await loginViaForm(page, 'alice', 'Fake-pass-123')
    await page.waitForURL((url) => url.pathname === '/')
    await expect(page.locator('.nav__name')).toHaveText('测试用户甲')
    await expect(page.locator('.side__link')).toHaveCount(4)
    const loginCall = api.last('POST', LOGIN)
    expect(loginCall?.body).toEqual({ username: 'alice', password: 'Fake-pass-123' })
    const stored = await storageSnapshot(page)
    expect(stored[STORAGE_KEYS.token]).toBe('e2e-fake-token-alice')
    expect(JSON.parse(stored[STORAGE_KEYS.user]).username).toBe('alice')
    await expect(page.locator('.home__title')).toHaveText('首页')
  })

  test('[A02] 登录空账号/空密码：表单校验提示、不发请求、不进入 loading', async ({ page }) => {
    const api = await mockApi(page)
    api.onPost(LOGIN, () => json(loginData(USER_A)))
    await page.goto('/login')
    await page.locator('.login__submit').click()
    await expect(page.locator('.el-form-item__error')).toContainText(['请输入用户名', '请输入密码'])
    expect(api.count('POST', LOGIN)).toBe(0)
    await expect(page.locator('.login__submit')).not.toHaveClass(/is-loading/)
    await page.locator('#login-username').fill('alice')
    await page.locator('.login__submit').click()
    await expect(page.locator('.el-form-item__error')).toContainText(['请输入密码'])
    await expect(page.locator('.el-form-item__error')).toHaveCount(1)
    expect(api.count('POST', LOGIN)).toBe(0)
  })

  test('[A03] 登录密码错误 401：展示后端消息、失败次数+1、不提前锁定', async ({ page }) => {
    const api = await mockApi(page)
    api.onPost(LOGIN, () => errorResponse(401, '用户名或密码错误，还可尝试 4 次', { code: 40101 }))
    await page.goto('/login')
    await loginViaForm(page, 'alice', 'Wrong-pass-1')
    await expect(page.locator('.el-alert__title')).toHaveText('用户名或密码错误，还可尝试 4 次')
    await expect(page.locator('.login__submit')).toBeEnabled()
    expect(api.count('POST', LOGIN)).toBe(1)
    const lockRaw = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.lock)
    expect(lockRaw).toBeTruthy()
    const lock = JSON.parse(lockRaw ?? '{}') as {
      active: string
      accounts: Record<string, { failed: number; lockedUntil: number }>
    }
    expect(lock.active).toBe('alice')
    expect(lock.accounts.alice.failed).toBe(1)
    expect(lock.accounts.alice.lockedUntil).toBe(0)
    await expect(page.locator('.el-alert__title')).not.toContainText('锁定')
  })

  test('[A04] 连续 5 次失败：锁定 15 分钟、按钮禁用、期间不发登录请求', async ({ page }) => {
    const api = await mockApi(page)
    let attempts = 0
    api.onPost(LOGIN, () => {
      attempts += 1
      if (attempts < 5) {
        return errorResponse(401, `用户名或密码错误，还可尝试 ${5 - attempts} 次`, { code: 40101 })
      }
      return errorResponse(423, '连续 5 次登录失败，账号已锁定 15 分钟', { code: 42301 })
    })
    await page.goto('/login')
    for (let round = 1; round <= 4; round += 1) {
      await loginViaForm(page, 'alice', 'Wrong-pass-1')
      await expect(page.locator('.el-alert__title')).toContainText(`还可尝试 ${5 - round} 次`)
    }
    await loginViaForm(page, 'alice', 'Wrong-pass-1')
    await expect(page.locator('.el-alert__title')).toContainText('连续 5 次登录失败，账号已锁定')
    await expect(page.locator('.el-alert__title')).toContainText('请 15 分钟后再试')
    await expect(page.locator('.login__submit')).toBeDisabled()
    expect(api.count('POST', LOGIN)).toBe(5)
    const lockRaw = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.lock)
    const lock = JSON.parse(lockRaw ?? '{}') as {
      accounts: Record<string, { failed: number; lockedUntil: number }>
    }
    const remainingMs = lock.accounts.alice.lockedUntil - Date.now()
    expect(lock.accounts.alice.failed).toBe(5)
    expect(remainingMs).toBeGreaterThan(14 * 60_000)
    expect(remainingMs).toBeLessThanOrEqual(15 * 60_000 + 5_000)
    // Even a programmatic submit during the lock window must not send a request.
    await page.evaluate(() => {
      const form = document.querySelector('form')
      form?.requestSubmit()
    })
    await page.waitForTimeout(150)
    expect(api.count('POST', LOGIN)).toBe(5)
    await expect(page.locator('.el-alert__title')).toContainText('连续 5 次登录失败，账号已锁定')
  })

  test('[A05] 服务端 423 锁定：使用服务端解锁时刻（晚于默认 15 分钟）', async ({ page }) => {
    const api = await mockApi(page)
    const unlockAt = new Date(Date.now() + 20 * 60_000)
    const iso =
      new Intl.DateTimeFormat('sv-SE', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
        .format(unlockAt)
        .replace(' ', 'T') + '+08:00'
    api.onPost(LOGIN, () => errorResponse(423, `账号已锁定，解锁时间 ${iso}`, { code: 42301 }))
    await page.goto('/login')
    await loginViaForm(page, 'alice', 'Wrong-pass-1')
    await expect(page.locator('.el-alert__title')).toContainText('账号已锁定')
    const lockRaw = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.lock)
    const lock = JSON.parse(lockRaw ?? '{}') as {
      accounts: Record<string, { failed: number; lockedUntil: number }>
    }
    const remainingMs = lock.accounts.alice.lockedUntil - Date.now()
    expect(remainingMs).toBeGreaterThan(18 * 60_000)
    expect(remainingMs).toBeLessThanOrEqual(20 * 60_000 + 5_000)
    await expect(page.locator('.login__submit')).toBeDisabled()
    await expect(page.locator('.el-alert__title')).toContainText('分钟后再试')
    await expect(page.locator('.el-alert__title')).toContainText('20 分钟')
    expect(api.count('POST', LOGIN)).toBe(1)
  })

  test('[A06] 登录网络异常：归类网络错误、不消耗失败次数、可重试成功', async ({ page }) => {
    const api = await mockApi(page)
    let attempts = 0
    api.onPost(LOGIN, () => {
      attempts += 1
      if (attempts === 1) return { abort: 'failed' }
      return json(loginData(USER_A))
    })
    await page.goto('/login')
    await loginViaForm(page, 'alice', 'Fake-pass-123')
    await expect(page.locator('.el-alert__title')).toContainText('网络异常')
    expect(api.count('POST', LOGIN)).toBe(1)
    await expect(page.locator('.login__submit')).toBeEnabled()
    const lockRaw = await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.lock)
    if (lockRaw) {
      const lock = JSON.parse(lockRaw) as {
        accounts?: Record<string, { failed: number }>
      }
      expect(lock.accounts?.alice?.failed ?? 0).toBe(0)
    }
    await page.locator('.login__submit').click()
    await page.waitForURL((url) => url.pathname === '/')
    expect(api.count('POST', LOGIN)).toBe(2)
    await expect(page.locator('.nav__name')).toHaveText('测试用户甲')
  })

  test('[A07] 临时密码账号：强制进入改密页，其他路由被守卫拦截', async ({ page }) => {
    const api = await mockApi(page)
    api.onPost(LOGIN, () => json(loginData(USER_TEMP)))
    await page.goto('/login')
    await loginViaForm(page, 'tempuser', 'Fake-pass-123')
    await page.waitForURL(
      (url) => url.pathname === '/profile' && url.searchParams.get('tab') === 'password',
    )
    await expect(page.getByText('修改密码', { exact: true }).first()).toBeVisible()
    await expect(page.locator('.el-form-item__label', { hasText: '原密码' })).toBeVisible()
    await page.goto('/category')
    await page.waitForURL(
      (url) => url.pathname === '/profile' && url.searchParams.get('tab') === 'password',
    )
    expect(await page.evaluate(() => location.pathname)).toBe('/profile')
    await page.goto('/search')
    await page.waitForURL(
      (url) => url.pathname === '/profile' && url.searchParams.get('tab') === 'password',
    )
  })

  test('[A08] 管理员入口：管理员进控制台；普通用户被拒；管理员从普通入口被引导', async ({
    page,
  }) => {
    const api = await mockApi(page)
    api.onPost(LOGIN, (call) => {
      const body = call.body as { username?: string } | null
      if (body?.username === 'admin') return json(loginData(ADMIN))
      return json(loginData(USER_A))
    })
    await page.goto('/login')
    // Admin from the regular entry is guided to the admin entry and session is cleared.
    await loginViaForm(page, 'admin', 'Fake-pass-123')
    await expect(page.locator('.el-alert__title')).toHaveText(
      '该账号为管理员，请点击「管理员登录」后登录',
    )
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBeNull()
    await page.locator('.login__admin-entry').click()
    await page.waitForURL((url) => url.pathname === '/admin-login')
    await expect(page.locator('.login__title')).toHaveText('管理员登录')
    await expect(page.locator('.login__mode')).toContainText('管理控制台')
    await loginViaForm(page, 'admin', 'Fake-pass-123')
    await page.waitForURL((url) => url.pathname === '/admin')
    await expect(page.locator('.side__link')).toHaveCount(5)
    await expect(page.locator('.side__link', { hasText: '管理控制台' })).toBeVisible()
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBe(
      'e2e-fake-token-admin',
    )
    // A regular user at the admin entry is rejected and gets no session.
    await page.evaluate(() => localStorage.clear())
    await page.goto('/admin-login')
    await loginViaForm(page, 'alice', 'Fake-pass-123')
    await expect(page.locator('.el-alert__title')).toHaveText(
      '该账号没有管理员权限，请使用管理员账号登录',
    )
    expect(await page.evaluate(() => location.pathname)).toBe('/admin-login')
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBeNull()
  })

  test('[A09] redirect 安全：站内路径保留；站外/协议相对/登录页回退首页', async ({ page }) => {
    // 5 组导航在并行负载下会受 Vite 首次编译/懒加载路由影响，放宽单个用例总时长，
    // 不改变任何安全断言；每个用例仍用 15s 轮询等待最终落地路径。
    test.setTimeout(90_000)
    const api = await mockApi(page)
    api.onPost(LOGIN, () => json(loginData(USER_A)))
    const cases: { redirect: string; expectedPath: string; expectedSearch?: string }[] = [
      {
        redirect: '/category?cat=project_application',
        expectedPath: '/category',
        expectedSearch: '?cat=project_application',
      },
      { redirect: 'https://evil.example/phish', expectedPath: '/' },
      { redirect: '//evil.example/phish', expectedPath: '/' },
      { redirect: '/login', expectedPath: '/' },
      { redirect: '/admin-login', expectedPath: '/' },
    ]
    await page.goto('/login')
    for (const item of cases) {
      await page.evaluate(() => localStorage.clear())
      await page.goto(`/login?redirect=${encodeURIComponent(item.redirect)}`)
      await loginViaForm(page, 'alice', 'Fake-pass-123')
      await expect
        .poll(() => new URL(page.url()).pathname, { timeout: 15_000 })
        .toBe(item.expectedPath)
      if (item.expectedSearch) {
        expect(await page.evaluate(() => location.search)).toBe(item.expectedSearch)
      }
    }
    expect(api.externalRequests).toEqual([])
  })

  test('[A10] 登录防重复提交：连续点击/Enter 只发一次请求，按钮 loading', async ({ page }) => {
    const api = await mockApi(page)
    api.onPost(LOGIN, () => ({ delayMs: 600, ...json(loginData(USER_A)) }))
    await page.goto('/login')
    await page.locator('#login-username').fill('alice')
    await page.locator('#login-password').fill('Fake-pass-123')
    await page.locator('.login__submit').click()
    await expect(page.locator('.login__submit')).toHaveClass(/is-loading/)
    await expect(page.locator('.login__submit')).toContainText('登录中')
    await page.locator('#login-password').press('Enter')
    await page.evaluate(() => document.querySelector('form')?.requestSubmit())
    await page.waitForURL((url) => url.pathname === '/')
    expect(api.count('POST', LOGIN)).toBe(1)
  })

  test('[A11] 退出登录：清会话与用户态数据；浏览器后退不能进入受保护页', async ({ page }) => {
    const api = await mockApi(page)
    await loginAs(page, USER_A, '/', {
      [historyKeyFor(USER_A)]: JSON.stringify(['甲用户历史搜索']),
      [STORAGE_KEYS.historyBase]: JSON.stringify(['旧设备搜索词']),
    })
    await expect(page.locator('.home__title')).toHaveText('首页')
    await logoutViaNav(page)
    const stored = await storageSnapshot(page)
    expect(stored[STORAGE_KEYS.token]).toBeUndefined()
    expect(stored[STORAGE_KEYS.user]).toBeUndefined()
    expect(stored[historyKeyFor(USER_A)]).toBeUndefined()
    expect(stored[STORAGE_KEYS.historyBase]).toBeUndefined()
    expect(api.count('POST', /^\/api\/v1\/auth\/logout$/)).toBe(1)
    await page.goBack()
    await page.waitForURL((url) => url.pathname === '/login')
    await expect(page.locator('.login__title')).toBeVisible()
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBeNull()
  })

  test('[A12] 任意业务请求 401：广播一次、清会话、带 redirect 跳登录且无循环', async ({ page }) => {
    const api = await mockApi(page)
    api.onGet(/^\/api\/v1\/articles$/, (call) => {
      // Home requests limit=100; the category page requests limit=10 and gets the 401.
      if (call.query.get('limit') === '100') {
        return json([], {
          total: 0,
          limit: 100,
          offset: 0,
          sort: 'published_desc',
          undated_excluded: 0,
        })
      }
      return {
        status: 401,
        headers: { 'www-authenticate': 'Bearer' },
        body: { code: 40101, msg: '未登录或登录已过期', data: null },
      }
    })
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    await page.addInitScript(() => {
      const w = window as unknown as { __unauthCount: number }
      w.__unauthCount = 0
      window.addEventListener('insight:unauthorized', () => {
        w.__unauthCount += 1
      })
    })
    await page.goto('/category')
    await page.waitForURL((url) => url.pathname === '/login')
    expect(await page.evaluate(() => new URLSearchParams(location.search).get('redirect'))).toBe(
      '/category',
    )
    await expect(page.locator('.login__title')).toBeVisible()
    const stored = await storageSnapshot(page)
    expect(stored[STORAGE_KEYS.token]).toBeUndefined()
    expect(
      await page.evaluate(() => (window as unknown as { __unauthCount: number }).__unauthCount),
    ).toBe(1)
    const categoryArticleCalls = () =>
      api.calls('GET', /^\/api\/v1\/articles$/).filter((item) => item.query.limit?.[0] === '10')
        .length
    expect(categoryArticleCalls()).toBe(1)
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => location.pathname)).toBe('/login')
    expect(categoryArticleCalls()).toBe(1)
  })

  test('[A13] 旧 token 迟到 401：用户已换号登录时不清新会话', async ({ page }) => {
    const api = await mockApi(page)
    // Hold the old session's /auth/me response until B is logged in. A fixed 2500ms
    // delay raced with logout/login clicks under heavy CI load: the late 401 could
    // arrive while the logout menu was still open and detach it. The gate makes the
    // ordering deterministic while still exercising the late-401-for-old-token path.
    let releaseOldMe!: () => void
    const oldMeGate = new Promise<void>((resolve) => {
      releaseOldMe = resolve
    })
    let meCalls = 0
    api.onGet(/^\/api\/v1\/auth\/me$/, async () => {
      meCalls += 1
      await oldMeGate
      return {
        status: 401,
        headers: { 'www-authenticate': 'Bearer' },
        body: { code: 40101, msg: '未登录或登录已过期', data: null },
      }
    })
    api.onPost(LOGIN, () => json(loginData(USER_B)))
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    // The old /auth/me request is now in flight and parked at the mock.
    await expect.poll(() => meCalls).toBe(1)
    await logoutViaNav(page)
    await loginViaForm(page, 'bob', 'Fake-pass-456')
    await page.waitForURL((url) => url.pathname === '/')
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBe(
      'e2e-fake-token-bob',
    )
    // Release the old A-session 401 only now; it must not clear B's new session.
    releaseOldMe()
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => location.pathname)).toBe('/')
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.token)).toBe(
      'e2e-fake-token-bob',
    )
    await expect(page.locator('.nav__name')).toHaveText('测试用户乙')
    expect(api.count('GET', /^\/api\/v1\/auth\/me$/)).toBe(1)
  })

  test('[A14] 账号 A→B 隔离：搜索历史、收藏、浏览历史、通知、偏好不显示 A 的数据', async ({
    page,
  }) => {
    const api = await mockApi(page)
    api.onPost(LOGIN, () => json(loginData(USER_B)))
    api.onGet(/^\/api\/v1\/notifications$/, (call) => {
      if (call.authorization.includes('alice')) {
        return json(
          [
            {
              id: 11,
              article_id: 'a-notice',
              kind: 'n',
              title: '甲的通知',
              message: '甲消息',
              created_at: '2026-12-30T02:00:00Z',
              read_at: null,
              read: false,
              url: null,
              source: null,
              category: null,
              published_at: null,
            },
          ],
          { total: 1, unread: 2, limit: 10 },
        )
      }
      return json(
        [
          {
            id: 21,
            article_id: 'b-notice',
            kind: 'n',
            title: '乙的通知',
            message: '乙消息',
            created_at: '2026-12-30T02:00:00Z',
            read_at: null,
            read: false,
            url: null,
            source: null,
            category: null,
            published_at: null,
          },
        ],
        { total: 1, unread: 1, limit: 10 },
      )
    })
    api.onGet(/^\/api\/v1\/me\/favorites$/, (call) => {
      if (call.authorization.includes('alice')) {
        return json(
          [
            {
              article_id: 'fav-a1',
              favorited_at: '2026-12-29T01:00:00Z',
              title: '甲账号收藏的公告',
              source: 'prov-sci-tech',
              url: 'https://example.invalid/a1',
              published_at: '2026-12-29 09:00:00',
              published_at_utc: '2026-12-29T01:00:00Z',
              category: 'project_application',
              category_confidence: 0.9,
              content_length: 500,
            },
          ],
          { total: 1, limit: 20, offset: 0 },
        )
      }
      return json([], { total: 0, limit: 20, offset: 0 })
    })
    api.onGet(/^\/api\/v1\/me\/preferences$/, (call) => {
      if (call.authorization.includes('alice')) {
        return json({ industries: ['next_gen_it'], push_enabled: false, digest_time: '08:00' })
      }
      return json({ industries: ['new_energy'], push_enabled: true, digest_time: '09:30' })
    })
    await loginAs(page, USER_A, '/', {
      [historyKeyFor(USER_A)]: JSON.stringify(['甲用户历史搜索词']),
    })
    await expect(page.locator('.nav__badge')).toHaveText('2')
    await page.locator('.side__link', { hasText: '信息检索' }).click()
    await expect(page.locator('.history__label')).toBeVisible()
    await expect(page.locator('.history')).toContainText('甲用户历史搜索词')
    await logoutViaNav(page)
    await loginViaForm(page, 'bob', 'Fake-pass-456')
    await page.waitForURL((url) => url.pathname === '/')
    await expect(page.locator('.nav__name')).toHaveText('测试用户乙')
    await expect(page.locator('.nav__badge')).toHaveText('1')
    await page.locator('.nav__bell-btn').click()
    await expect(page.locator('.nav__bell-panel')).toContainText('乙的通知')
    await expect(page.locator('.nav__bell-panel')).not.toContainText('甲的通知')
    await page.locator('.nav__bell-btn').click()
    await page.locator('.side__link', { hasText: '信息检索' }).click()
    await expect(page.locator('.history')).toHaveCount(0)
    await expect(page.getByText('甲用户历史搜索词')).toHaveCount(0)
    const stored = await storageSnapshot(page)
    expect(stored[historyKeyFor(USER_A)]).toBeUndefined()
    expect(stored[historyKeyFor(USER_B)] ?? '').not.toContain('甲用户历史搜索词')
    await page.locator('.side__link', { hasText: '个人中心' }).click()
    await expect(page.getByText('甲账号收藏的公告')).toHaveCount(0)
    await expect(page.getByText('还没有收藏任何公告')).toBeVisible()
    await page.getByRole('tab', { name: '浏览历史' }).click()
    await expect(page.getByText('还没有浏览记录')).toBeVisible()
    await page.getByRole('tab', { name: '个性化设置' }).click()
    await expect(page.locator('.el-checkbox', { hasText: '新能源' })).toHaveClass(/is-checked/)
    await expect(page.locator('.el-checkbox', { hasText: '新一代信息技术' })).not.toHaveClass(
      /is-checked/,
    )
  })
})
