import { test, expect } from './support/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { mockApi, json, type MockApi } from './support/mock-api'
import { loginAs } from './support/actions'
import {
  USER_A,
  ADMIN,
  CATEGORIES,
  CATEGORY_STATS,
  articleItems,
  articleDetail,
  checklist,
  listMeta,
  recommendationItem,
  todoItem,
  notificationItem,
  searchPayload,
  jobFixture,
} from './support/data'

interface MatrixMeta {
  browser: string
  channel: string
  viewport: { width: number; height: number }
  deviceScaleFactor: number
  zoom: string
  primary: boolean
}

const EVIDENCE_ROOT = resolve(process.cwd(), 'e2e', 'evidence', 'matrix')

function pngSize(buffer: Buffer): { width: number; height: number } {
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

function installSampleData(api: MockApi): void {
  api.onGet(/^\/api\/v1\/categories$/, () => json(CATEGORIES))
  api.onGet(/^\/api\/v1\/categories\/stats$/, () => json(CATEGORY_STATS))
  api.onGet(/^\/api\/v1\/articles$/, (call) => {
    const limit = Number(call.query.get('limit') ?? 10)
    const offset = Number(call.query.get('offset') ?? 0)
    return json(articleItems(6), listMeta(6, limit, offset))
  })
  api.onGet(/^\/api\/v1\/recommendations$/, (call) =>
    json(
      [
        recommendationItem({ article_id: 'rec-1', title: '推荐公告一：高价值项目' }),
        recommendationItem({ article_id: 'rec-2', title: '推荐公告二：资金补贴' }),
      ],
      { total: 2, limit: Number(call.query.get('limit') ?? 10), personalized: false },
    ),
  )
  api.onGet(/^\/api\/v1\/todos$/, () => json([todoItem(1), todoItem(2)], { total: 2 }))
  api.onGet(/^\/api\/v1\/notifications$/, () =>
    json([notificationItem(1, { title: '示例通知' })], { total: 1, unread: 1, limit: 10 }),
  )
  api.onGet(/^\/api\/v1\/articles\/art-001$/, () => json(articleDetail()))
  api.onGet(/^\/api\/v1\/articles\/art-001\/checklist$/, () => json(checklist()))
  api.onGet(/^\/api\/v1\/search$/, () => json(searchPayload()))
  api.onGet(/^\/api\/v1\/jobs\/job-1$/, () =>
    json(
      jobFixture({
        id: 'job-1',
        status: 'running',
        progress: {
          total: 10,
          succeeded: 3,
          running: 1,
          queued: 6,
          retryable: 0,
          failed: 0,
          skipped: 0,
          percent: 30,
        },
        attempts: {
          provider_attempts: 4,
          total_retries: 1,
          budget_deferrals: 0,
          max_attempts: 3,
        },
      }),
    ),
  )
}

function matrixMeta(testInfo: { project: { metadata?: Record<string, unknown> } }): MatrixMeta {
  const meta = testInfo.project.metadata?.matrix as MatrixMeta | undefined
  if (!meta) throw new Error('missing matrix project metadata')
  return meta
}

async function savePng(
  page: import('@playwright/test').Page,
  file: string,
): Promise<{ width: number; height: number }> {
  const buffer = await page.screenshot({ path: file, animations: 'disabled' })
  return pngSize(buffer)
}

test.describe('[MATRIX] 客户端浏览器矩阵', () => {
  test('[MATRIX] 运行时元数据与登录页/首页像素证据（真实浏览器/视口/DPR/缩放）', async ({
    page,
    browser,
  }, testInfo) => {
    const api = await mockApi(page)
    installSampleData(api)
    const meta = matrixMeta(testInfo)
    test.setTimeout(180_000)
    const cellDir = resolve(EVIDENCE_ROOT, testInfo.project.name)
    mkdirSync(cellDir, { recursive: true })
    const expectedPixels = {
      width: Math.round(meta.viewport.width * meta.deviceScaleFactor),
      height: Math.round(meta.viewport.height * meta.deviceScaleFactor),
    }

    await page.goto('/login')
    await expect(page.locator('.login__title')).toBeVisible()
    const runtime = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      dpr: window.devicePixelRatio,
      lang: document.documentElement.lang,
      userAgent: navigator.userAgent,
      screenWidth: screen.width,
      screenHeight: screen.height,
    }))
    expect(runtime.innerWidth).toBe(meta.viewport.width)
    expect(runtime.innerHeight).toBe(meta.viewport.height)
    expect(runtime.dpr).toBe(meta.deviceScaleFactor)
    expect(runtime.lang.toLowerCase()).toMatch(/^zh/)
    if (meta.browser === 'edge') {
      expect(runtime.userAgent).toContain('Edg/')
    } else {
      expect(runtime.userAgent).toMatch(/Chrome\//)
      expect(runtime.userAgent).not.toContain('Edg/')
    }

    const loginSize = await savePng(page, resolve(cellDir, '01-login.png'))
    expect(loginSize).toEqual(expectedPixels)

    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    await expect(page.locator('.cards__item')).toHaveCount(3)
    await expect(page.locator('.rec__item')).toHaveCount(2)
    await expect(page.locator('.todo__item')).toHaveCount(2)
    const homeSize = await savePng(page, resolve(cellDir, '02-home.png'))
    expect(homeSize).toEqual(expectedPixels)

    writeFileSync(
      resolve(cellDir, 'runtime.json'),
      JSON.stringify(
        {
          project: testInfo.project.name,
          browserVersion: browser.version(),
          browser: meta.browser,
          channel: meta.channel,
          viewport: meta.viewport,
          deviceScaleFactor: meta.deviceScaleFactor,
          zoom: meta.zoom,
          primary: meta.primary,
          expectedScreenshotPixels: expectedPixels,
          loginScreenshotPixels: loginSize,
          homeScreenshotPixels: homeSize,
          runtime,
        },
        null,
        2,
      ),
    )
  })

  test('[MATRIX] 关键页面截图证据（分类/检索/详情/个人中心/作业/管理台）', async ({
    page,
  }, testInfo) => {
    const api = await mockApi(page)
    installSampleData(api)
    const meta = matrixMeta(testInfo)
    test.setTimeout(180_000)
    const cellDir = resolve(EVIDENCE_ROOT, testInfo.project.name)
    mkdirSync(cellDir, { recursive: true })
    const expectedPixels = {
      width: Math.round(meta.viewport.width * meta.deviceScaleFactor),
      height: Math.round(meta.viewport.height * meta.deviceScaleFactor),
    }

    await loginAs(page, USER_A, '/category')
    await expect(page.locator('.results .card')).toHaveCount(6)
    expect(await savePng(page, resolve(cellDir, '03-category.png'))).toEqual(expectedPixels)

    await page.goto('/search?q=项目申报')
    await expect(page.locator('.results .card')).toHaveCount(3)
    expect(await savePng(page, resolve(cellDir, '04-search.png'))).toEqual(expectedPixels)

    await page.goto('/article/art-001')
    await expect(page.locator('.head__title')).toContainText('重点研发计划项目申报通知')
    await expect(page.locator('.body--rich')).toBeVisible()
    expect(await savePng(page, resolve(cellDir, '05-article.png'))).toEqual(expectedPixels)

    await page.goto('/profile')
    await expect(page.locator('.profile')).toBeVisible()
    await expect(page.locator('.profile')).toContainText('测试用户甲')
    expect(await savePng(page, resolve(cellDir, '06-profile.png'))).toEqual(expectedPixels)

    await loginAs(page, ADMIN, '/jobs?id=job-1')
    await expect(page.locator('.jobs__card-head')).toContainText('运行中')
    expect(await savePng(page, resolve(cellDir, '07-jobs.png'))).toEqual(expectedPixels)

    await page.goto('/admin')
    await expect(page.locator('.admin')).toBeVisible()
    expect(await savePng(page, resolve(cellDir, '08-admin.png'))).toEqual(expectedPixels)
  })

  test('[MATRIX][A11Y] axe-core WCAG 2.0/2.1 A+AA 全路由扫描', async ({ page }, testInfo) => {
    test.setTimeout(120_000)
    const api = await mockApi(page)
    installSampleData(api)
    // Scan under the OS reduced-motion preference so Element Plus enter/zoom
    // animations finish instantly; this removes transient opacity blending from
    // color-contrast sampling without changing any layout or semantics.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const routes: { path: string; user: typeof USER_A | null; ready: string }[] = [
      { path: '/login', user: null, ready: '.login__title' },
      { path: '/', user: USER_A, ready: '.home__title' },
      { path: '/category', user: USER_A, ready: '.results .card' },
      { path: '/search?q=项目申报', user: USER_A, ready: '.results .card' },
      { path: '/article/art-001', user: USER_A, ready: '.head__title' },
      { path: '/profile', user: USER_A, ready: '.profile' },
      { path: '/jobs?id=job-1', user: ADMIN, ready: '.jobs__card-head' },
      { path: '/admin', user: ADMIN, ready: '.admin' },
    ]
    const violations: Record<string, unknown>[] = []
    for (const route of routes) {
      if (route.user) {
        await loginAs(page, route.user, route.path)
      } else {
        if (page.url().startsWith('http')) {
          await page.evaluate(() => localStorage.clear())
        }
        await page.goto(route.path)
      }
      await expect(page.locator(route.ready).first()).toBeVisible({ timeout: 12_000 })
      // Wait out the route fade (200ms) before axe samples colors: an in-flight opacity
      // transition would otherwise blend text/background and produce false contrast results.
      await expect
        .poll(() => page.locator('.fade-enter-active, .fade-leave-active').count(), {
          timeout: 5_000,
        })
        .toBe(0)
      await page.waitForTimeout(150)
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      for (const item of result.violations) {
        violations.push({
          project: testInfo.project.name,
          route: route.path,
          id: item.id,
          impact: item.impact,
          help: item.help,
          nodes: item.nodes.map((n) => ({
            target: n.target,
            html: n.html,
            failureSummary: n.failureSummary,
          })),
        })
      }
    }
    expect(violations, JSON.stringify(violations, null, 2)).toEqual([])
  })

  test('[MATRIX][A11Y] 手写语义/标签/键盘焦点/横向溢出/移动触控目标检查', async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000)
    const api = await mockApi(page)
    installSampleData(api)
    const meta = matrixMeta(testInfo)
    const routes: { path: string; user: typeof USER_A | null; ready: string }[] = [
      { path: '/login', user: null, ready: '.login__title' },
      { path: '/', user: USER_A, ready: '.home__title' },
      { path: '/category', user: USER_A, ready: '.results .card' },
      { path: '/search?q=项目申报', user: USER_A, ready: '.results .card' },
      { path: '/article/art-001', user: USER_A, ready: '.head__title' },
      { path: '/profile', user: USER_A, ready: '.profile' },
      { path: '/jobs?id=job-1', user: ADMIN, ready: '.jobs__card-head' },
      { path: '/admin', user: ADMIN, ready: '.admin' },
    ]
    const failures: string[] = []
    for (const route of routes) {
      if (route.user) {
        await loginAs(page, route.user, route.path)
      } else {
        if (page.url().startsWith('http')) {
          await page.evaluate(() => localStorage.clear())
        }
        await page.goto(route.path)
      }
      await expect(page.locator(route.ready).first()).toBeVisible({ timeout: 12_000 })
      await page.waitForTimeout(250)
      const audit = await page.evaluate(() => {
        const isVisible = (el: Element): boolean => {
          const html = el as HTMLElement
          const style = getComputedStyle(html)
          const rect = html.getBoundingClientRect()
          return (
            style.display !== 'none' &&
            style.visibility !== 'hidden' &&
            parseFloat(style.opacity || '1') > 0 &&
            rect.width > 0 &&
            rect.height > 0 &&
            !el.closest('[aria-hidden="true"]')
          )
        }
        const textOf = (el: Element | null): string =>
          (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
        const accessibleName = (el: Element): string => {
          const aria = el.getAttribute('aria-label')?.trim()
          if (aria) return aria
          const labelledBy = el.getAttribute('aria-labelledby')
          if (labelledBy) {
            const text = labelledBy
              .split(/\s+/)
              .map((id) => textOf(document.getElementById(id)))
              .join(' ')
              .trim()
            if (text) return text
          }
          const tag = el.tagName.toLowerCase()
          if (tag === 'input' || tag === 'select' || tag === 'textarea') {
            const html = el as HTMLInputElement
            if (html.id) {
              const label = document.querySelector(`label[for="${CSS.escape(html.id)}"]`)
              if (textOf(label)) return textOf(label)
            }
            const wrapping = el.closest('label')
            if (textOf(wrapping)) return textOf(wrapping)
            if (el.getAttribute('title')?.trim()) return el.getAttribute('title')!.trim()
            if (el.getAttribute('placeholder')?.trim())
              return el.getAttribute('placeholder')!.trim()
            if (tag === 'input' && /^(button|submit|reset)$/i.test(html.type) && html.value.trim())
              return html.value.trim()
            return ''
          }
          if (tag === 'img') return el.getAttribute('alt')?.trim() ?? ''
          return (
            textOf(el) ||
            el.getAttribute('title')?.trim() ||
            el.getAttribute('aria-description')?.trim() ||
            ''
          )
        }
        const interactive = Array.from(
          document.querySelectorAll(
            'a[href],button,input:not([type="hidden"]),select,textarea,[role="button"],[role="tab"],[role="menuitem"],[role="link"],[role="switch"]',
          ),
        ).filter(isVisible)
        const missingNames = interactive
          .filter((el) => !accessibleName(el))
          .map((el) => `${el.tagName.toLowerCase()}.${el.className || '(no-class)'}`)
        const imgsMissingAlt = Array.from(document.querySelectorAll('img'))
          .filter(isVisible)
          .filter((img) => !img.hasAttribute('alt'))
          .map((img) => img.getAttribute('src') || '(no-src)')
        const ids = Array.from(document.querySelectorAll('[id]')).map((el) => el.id)
        const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index)
        const visibleMains = Array.from(document.querySelectorAll('main')).filter(isVisible).length
        const visibleNavs = Array.from(document.querySelectorAll('nav')).filter(isVisible).length
        const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'))
          .filter(isVisible)
          .map((h) => Number(h.tagName.slice(1)))
        const levels: number[] = []
        for (const level of headings) {
          if (levels[levels.length - 1] !== level) levels.push(level)
        }
        const overflow =
          Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
          window.innerWidth
        const navLinks = Array.from(document.querySelectorAll('.side__link')).filter(isVisible)
        const navTargets = navLinks.map((el) => {
          const rect = el.getBoundingClientRect()
          return {
            text: textOf(el),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          }
        })
        const focusables = interactive.filter((el) => {
          const tabindex = el.getAttribute('tabindex')
          return !el.hasAttribute('disabled') && tabindex !== '-1'
        }).length
        return {
          lang: document.documentElement.lang,
          missingNames,
          imgsMissingAlt,
          duplicateIds,
          visibleMains,
          visibleNavs,
          levels,
          overflow,
          navTargets,
          focusables,
        }
      })
      const prefix = `${route.path} (${meta.viewport.width}x${meta.viewport.height} @${meta.deviceScaleFactor}x)`
      if (!audit.lang.toLowerCase().startsWith('zh'))
        failures.push(`${prefix}: html lang missing/not zh`)
      if (audit.visibleMains !== 1)
        failures.push(`${prefix}: expected 1 visible <main>, got ${audit.visibleMains}`)
      // The login page is intentionally a standalone form without site navigation.
      if (route.path !== '/login' && audit.visibleNavs < 1)
        failures.push(`${prefix}: no visible <nav> landmark`)
      if (audit.missingNames.length)
        failures.push(
          `${prefix}: controls without accessible name: ${audit.missingNames.join(', ')}`,
        )
      if (audit.imgsMissingAlt.length)
        failures.push(`${prefix}: visible img missing alt: ${audit.imgsMissingAlt.join(', ')}`)
      if (audit.duplicateIds.length)
        failures.push(`${prefix}: duplicate ids: ${[...new Set(audit.duplicateIds)].join(', ')}`)
      if (audit.overflow > 1) failures.push(`${prefix}: horizontal overflow ${audit.overflow}px`)
      if (audit.levels.length && audit.levels[0] !== 1)
        failures.push(`${prefix}: first visible heading is h${audit.levels[0]}, expected h1`)
      for (let i = 1; i < audit.levels.length; i += 1) {
        if (audit.levels[i] - audit.levels[i - 1] > 1) {
          failures.push(
            `${prefix}: heading level skips h${audit.levels[i - 1]} -> h${audit.levels[i]}`,
          )
        }
      }
      if (audit.focusables < 1) failures.push(`${prefix}: no keyboard-focusable controls`)
      if (meta.viewport.width <= 768) {
        for (const target of audit.navTargets) {
          if (target.width < 44 || target.height < 44) {
            failures.push(
              `${prefix}: mobile nav target '${target.text}' is ${target.width}x${target.height}, expected >=44x44`,
            )
          }
        }
      }
    }

    // Keyboard: skip-link -> main -> first main control keeps a visible focus indicator.
    await loginAs(page, USER_A, '/')
    await expect(page.locator('.home__title')).toHaveText('首页')
    await page.locator('body').press('Tab')
    await expect(page.locator('.skip-link')).toBeFocused()
    const skipOutline = await page.locator('.skip-link').evaluate((el) => {
      const s = getComputedStyle(el)
      return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, boxShadow: s.boxShadow }
    })
    if (skipOutline.outlineStyle === 'none' || skipOutline.outlineWidth === '0px') {
      failures.push(`skip-link has no visible focus outline: ${JSON.stringify(skipOutline)}`)
    }
    await page.keyboard.press('Enter')
    await expect(page.locator('#main-content')).toBeFocused()
    await page.keyboard.press('Tab')
    const focusState = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      if (!el) return null
      const s = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return {
        tag: el.tagName.toLowerCase(),
        className: typeof el.className === 'string' ? el.className : '',
        inMain: Boolean(el.closest('#main-content')),
        outlineStyle: s.outlineStyle,
        outlineWidth: s.outlineWidth,
        boxShadow: s.boxShadow,
        width: rect.width,
        height: rect.height,
      }
    })
    if (!focusState?.inMain) {
      failures.push(
        `Tab after main-content did not land inside main: ${JSON.stringify(focusState)}`,
      )
    } else {
      const hasIndicator =
        (focusState.outlineStyle !== 'none' && focusState.outlineWidth !== '0px') ||
        (focusState.boxShadow !== 'none' && focusState.boxShadow !== '')
      if (!hasIndicator) {
        failures.push(
          `focused control has no visible outline/box-shadow: ${JSON.stringify(focusState)}`,
        )
      }
    }

    expect(failures, failures.join('\n')).toEqual([])
  })
})
