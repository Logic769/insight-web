#!/usr/bin/env node
/* global document */
/**
 * WP5 Web Vitals 本地测量脚本（静态 dist + mock API，隔离无外网）。
 * 测：LCP / INP(交互延迟代理) / CLS、route transition、long task、列表滚动 JS 堆内存。
 * 每个 profile 跑 3 次独立冷缓存 context，输出每次原始值与中位数 JSON。
 * 用法：node scripts/wp5-web-vitals.mjs [--out=file.json] [--runs=3]
 */
import { createServer } from 'node:http'
import { readFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, resolve, normalize } from 'node:path'
import { gzipSync } from 'node:zlib'
import { chromium } from '@playwright/test'

for (const key of Object.keys(process.env)) {
  if (/^(http|https|all|no)_proxy$/i.test(key) || /^node_use_env_proxy$/i.test(key)) delete process.env[key]
}

const args = Object.fromEntries(
  process.argv.slice(2).map((item) => {
    const [key, ...rest] = item.replace(/^--/, '').split('=')
    return [key, rest.join('=') || '1']
  }),
)
const DIST = resolve(process.cwd(), args.dist ?? 'dist')
const BASE = args.base ?? '/'
const RUNS = Number(args.runs ?? 3)
const OUT = args.out ?? ''

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}
const gzipCache = new Map()
function payloadOf(file, ext) {
  const raw = readFileSync(file)
  if (['.js', '.css', '.html', '.svg', '.json'].includes(ext) && raw.length > 1024) {
    if (!gzipCache.has(file)) gzipCache.set(file, gzipSync(raw, { level: 6 }))
    return { body: gzipCache.get(file), encoding: 'gzip' }
  }
  return { body: raw, encoding: '' }
}
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1')
  let rel = decodeURIComponent(url.pathname)
  if (rel.startsWith(BASE)) rel = rel.slice(BASE.length)
  else if (rel === BASE.replace(/\/$/, '')) rel = ''
  const safe = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, '')
  let file = join(DIST, safe)
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
  const ext = extname(file)
  const { body, encoding } = payloadOf(file, ext)
  res.writeHead(200, {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    ...(encoding ? { 'content-encoding': encoding } : {}),
  })
  res.end(body)
})
await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
const origin = `http://127.0.0.1:${server.address().port}`

const HOME_USER = {
  id: 7, username: 'alice', display_name: '测试用户甲', department: '综合处', role: 'user', status: 'active',
  must_change_password: false, last_login_at: '2026-12-01T08:00:00Z', created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z', is_admin: false,
}
const makeArticle = (i) => ({
  article_id: `a${i}`, source: 'ctp_kjb', url: `https://example.com/a${i}`, title: `示例公告 ${i}`,
  published_at: '2026-12-31 09:00:00', published_at_utc: '2026-12-31 01:00:00', content_length: 1000,
  category: 'project_application', category_confidence: 0.9, category_engine: 'llm', industry: 'next_gen_it',
  industry_confidence: 0.9, industry_engine: 'llm', tag_engine: 'llm', extract_engine: 'gne',
  analyzed_at: '2026-12-31 10:00:00', body: null, tags: [], relevance_score: 0.8, value_score: 0.85, value_band: 'high',
})
const wrap = (data, meta) => JSON.stringify({ code: 0, msg: 'ok', data, ...(meta ? { meta } : {}) })

const PROFILES = [
  { name: 'desktop', viewport: { width: 1440, height: 900 } },
  { name: 'mobile', viewport: { width: 390, height: 844 } },
]
const INIT_SCRIPT = (user) => {
  window.__lcp = 0
  window.__cls = 0
  window.__inp = 0
  window.__longTasks = []
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__lcp = Math.max(window.__lcp, entry.startTime)
    }).observe({ type: 'largest-contentful-paint', buffered: true })
  } catch { /* ignore unsupported observer */ }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value
    }).observe({ type: 'layout-shift', buffered: true })
  } catch { /* ignore unsupported observer */ }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.interactionId && entry.duration) window.__inp = Math.max(window.__inp, entry.duration)
      }
    }).observe({ type: 'event', buffered: true, durationThreshold: 16 })
  } catch { /* ignore unsupported observer */ }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__longTasks.push({ start: entry.startTime, duration: entry.duration })
    }).observe({ type: 'longtask', buffered: true })
  } catch { /* ignore unsupported observer */ }
  if (!location.pathname.endsWith('/login')) {
    localStorage.setItem('insight-web.auth.token', 'e2e-fake-token-alice')
    localStorage.setItem('insight-web.auth.user', JSON.stringify(user))
  }
}

const browser = await chromium.launch({
  channel: process.env.E2E_CHANNEL ?? 'chrome',
  headless: true,
  args: ['--no-proxy-server', '--disable-background-networking', '--enable-precise-memory-info'],
})
const allRuns = []
for (const profile of PROFILES) {
  for (let run = 1; run <= RUNS; run += 1) {
    const context = await browser.newContext({
      viewport: profile.viewport,
      locale: 'zh-CN',
      timezoneId: 'Asia/Shanghai',
    })
    const page = await context.newPage()
    await page.addInitScript(INIT_SCRIPT, HOME_USER)
    await page.route(/\/v1\//, async (route) => {
      const url = new URL(route.request().url())
      const pathname = url.pathname
      const json = (body, meta) => route.fulfill({ status: 200, contentType: 'application/json', body: wrap(body, meta) })
      if (pathname.endsWith('/auth/me')) return json(HOME_USER)
      if (pathname.endsWith('/notifications')) return json([], { total: 0, unread: 0, limit: 10 })
      if (pathname.endsWith('/categories/stats')) return json([{ category: 'project_application', count: 40, avg_confidence: 0.9 }])
      if (pathname.endsWith('/categories')) return json([{ id: 'project_application', name: '项目申报', description: '', keywords: [], tags: [], article_count: 40 }])
      if (pathname.endsWith('/articles')) {
        const limit = Math.min(Number(url.searchParams.get('limit') ?? 10), 100)
        const offset = Number(url.searchParams.get('offset') ?? 0)
        const items = Array.from({ length: Math.max(0, Math.min(limit, 100 - offset)) }, (_, i) => makeArticle(offset + i + 1))
        return json(items, { total: 100, limit, offset, sort: 'published_desc', undated_excluded: 0 })
      }
      if (pathname.endsWith('/recommendations')) return json([{ ...makeArticle(1), relevance: 0.7, profile_reason: '测试' }], { total: 1, limit: 10, personalized: true })
      if (pathname.endsWith('/todos')) return json([], { total: 0 })
      if (pathname.endsWith('/tags') || pathname.endsWith('/sources') || pathname.endsWith('/industries')) return json([])
      return route.fulfill({ status: 404, contentType: 'application/json', body: wrap(null) })
    })
    const started = Date.now()
    await page.goto(`${origin}${BASE}`, { waitUntil: 'load', timeout: 60_000 })
    await page.waitForSelector('.home__title', { timeout: 60_000 })
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    const appMountedAt = await page.evaluate(() => performance.now())
    // 一次真实交互用于 INP 代理（刷新首页数据）
    await page.locator('.home__refresh-btn').click()
    await page.waitForTimeout(250)
    // 路由切换（SPA）：点击侧栏「分类浏览」到列表内容就绪
    await page.evaluate(() => { window.__routeStart = performance.now() })
    await page.locator('.side__link', { hasText: '分类浏览' }).click({ force: true })
    await page.waitForSelector('.category .card', { timeout: 30_000 })
    const routeTransitionMs = await page.evaluate(() => Math.round(performance.now() - window.__routeStart))
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    // 列表滚动内存：滚到底再回顶，记录堆增量
    const memoryBefore = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null)
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    await page.waitForTimeout(300)
    const memoryAfterScroll = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.waitForTimeout(120)
    const metrics = await page.evaluate(() => {
      const nav = performance.getEntriesByType('navigation')[0]
      const paints = performance.getEntriesByType('paint')
      const resources = performance.getEntriesByType('resource')
      return {
        domContentLoaded: Math.round(nav?.domContentLoadedEventEnd ?? 0),
        load: Math.round(nav?.loadEventEnd ?? 0),
        fcp: Math.round(paints.find((p) => p.name === 'first-contentful-paint')?.startTime ?? 0),
        lcp: Math.round(window.__lcp ?? 0),
        cls: Number((window.__cls ?? 0).toFixed(5)),
        inpMs: Math.round(window.__inp ?? 0),
        longTasks: window.__longTasks ?? [],
        resourceCount: resources.length,
        jsTransferBytes: resources.filter((r) => r.name.endsWith('.js')).reduce((t, r) => t + (r.transferSize || 0), 0),
      }
    })
    allRuns.push({
      profile: profile.name,
      run,
      target: '/',
      wallMs: Date.now() - started,
      appMountedAt: Math.round(appMountedAt),
      fcp: metrics.fcp,
      lcp: metrics.lcp,
      cls: metrics.cls,
      inpMs: metrics.inpMs,
      routeTransitionMs,
      domContentLoaded: metrics.domContentLoaded,
      load: metrics.load,
      longTaskCount: metrics.longTasks.length,
      longTaskTotalMs: Math.round(metrics.longTasks.reduce((t, l) => t + l.duration, 0)),
      memoryBeforeBytes: memoryBefore,
      memoryAfterScrollBytes: memoryAfterScroll,
      memoryDeltaBytes: memoryBefore !== null && memoryAfterScroll !== null ? memoryAfterScroll - memoryBefore : null,
      resourceCount: metrics.resourceCount,
      jsTransferBytes: metrics.jsTransferBytes,
    })
    await context.close()
  }
}
await browser.close()
await new Promise((resolveClose) => server.close(resolveClose))

function median(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b)
  if (!nums.length) return null
  const mid = Math.floor(nums.length / 2)
  return nums.length % 2 ? nums[mid] : Math.round(((nums[mid - 1] + nums[mid]) / 2) * 1000) / 1000
}
const aggregate = {}
for (const profile of PROFILES) {
  const runs = allRuns.filter((item) => item.profile === profile.name)
  aggregate[profile.name] = Object.fromEntries(
    ['appMountedAt', 'fcp', 'lcp', 'cls', 'inpMs', 'routeTransitionMs', 'longTaskCount', 'longTaskTotalMs', 'memoryDeltaBytes', 'jsTransferBytes', 'load'].map((key) => [key, median(runs.map((item) => item[key]))]),
  )
}
const report = {
  generatedAt: new Date().toISOString(),
  note: 'Local static dist + mock API; INP is Interaction-to-Next-Paint proxy from Event Timing; 3 cold-cache runs per profile, median reported. Mobile is viewport emulation, not throttled network/CPU.',
  profiles: aggregate,
  runs: allRuns,
}
if (OUT) {
  const outFile = resolve(process.cwd(), OUT)
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, JSON.stringify(report, null, 2))
}
console.log(JSON.stringify({ profiles: aggregate, runs: allRuns.length }, null, 2))
