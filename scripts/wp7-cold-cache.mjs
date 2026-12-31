#!/usr/bin/env node
/**
 * WP7 冷缓存首屏测量（隔离本地静态服务器；镜像 Nginx gzip 级别 6；不发外网请求）。
 * 用法：node scripts/wp7-cold-cache.mjs [--path=/login] [--runs=1] [--out=file.json]
 * 输出：初始资源传输字节（gzip 后）、解码字节、FCP、DOMContentLoaded/Load、长任务、应用挂载时间。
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
const BASE = args.base ?? '/insight/'
const TARGET = args.path ?? '/login'
const RUNS = Number(args.runs ?? 1)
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
const port = server.address().port
const origin = `http://127.0.0.1:${port}`

const HOME_USER = {
  id: 7, username: 'alice', display_name: '测试用户甲', department: '综合处', role: 'user', status: 'active',
  must_change_password: false, last_login_at: '2026-12-01T08:00:00Z', created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z', is_admin: false,
}
const ARTICLE = {
  article_id: 'a1', source: 'ctp_kjb', url: 'https://example.com/a1', title: '示例公告',
  published_at: '2026-12-31 09:00:00', published_at_utc: '2026-12-31 01:00:00', content_length: 1000,
  category: 'project_application', category_confidence: 0.9, category_engine: 'llm', industry: 'next_gen_it',
  industry_confidence: 0.9, industry_engine: 'llm', tag_engine: 'llm', extract_engine: 'gne',
  analyzed_at: '2026-12-31 10:00:00', body: null, tags: [], relevance_score: 0.8, value_score: 0.85, value_band: 'high',
}
const wrap = (data, meta) => JSON.stringify({ code: 0, msg: 'ok', data, ...(meta ? { meta } : {}) })

const browser = await chromium.launch({
  channel: process.env.E2E_CHANNEL ?? 'chrome',
  headless: true,
  args: ['--no-proxy-server', '--disable-background-networking'],
})
const results = []
for (let run = 1; run <= RUNS; run += 1) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  })
  const page = await context.newPage()
  await page.addInitScript((user) => {
    window.__longTasks = []
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.__longTasks.push({ start: entry.startTime, duration: entry.duration })
      }).observe({ type: 'longtask', buffered: true })
    } catch {
      // 不支持 longtask 的浏览器忽略
    }
    if (location.pathname !== '/insight/login') {
      localStorage.setItem('insight-web.auth.token', 'e2e-fake-token-alice')
      localStorage.setItem('insight-web.auth.user', JSON.stringify(user))
    }
  }, HOME_USER)
  await page.route('**/insight/api/**', async (route) => {
    const { pathname } = new URL(route.request().url())
    const json = (body, meta) => route.fulfill({ status: 200, contentType: 'application/json', body: wrap(body, meta) })
    if (pathname.endsWith('/auth/me')) return json(HOME_USER)
    if (pathname.endsWith('/notifications')) return json([], { total: 0, unread: 0, limit: 10 })
    if (pathname.endsWith('/categories/stats')) return json([{ category: 'project_application', count: 1, avg_confidence: 0.9 }])
    if (pathname.endsWith('/categories')) return json([{ id: 'project_application', name: '项目申报', description: '', keywords: [], tags: [], article_count: 1 }])
    if (pathname.endsWith('/articles')) return json([ARTICLE], { total: 1, limit: 100, offset: 0, sort: 'published_desc', undated_excluded: 0 })
    if (pathname.endsWith('/recommendations')) return json([{ ...ARTICLE, relevance: 0.7, profile_reason: '测试' }], { total: 1, limit: 10, personalized: true })
    if (pathname.endsWith('/todos')) return json([], { total: 0 })
    if (pathname.endsWith('/tags') || pathname.endsWith('/sources') || pathname.endsWith('/industries')) return json([])
    return route.fulfill({ status: 404, contentType: 'application/json', body: wrap(null) })
  })
  const url = `${origin}${BASE}${TARGET.replace(/^\//, '')}`
  const started = Date.now()
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 })
  const selector = TARGET.startsWith('/login') ? '.login__title' : '.home__title'
  await page.waitForSelector(selector, { timeout: 60_000 })
  const appMountedAt = await page.evaluate(() => performance.now())
  await page.evaluate(() => new Promise((resolveTick) => requestAnimationFrame(() => requestAnimationFrame(resolveTick))))
  const metrics = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0]
    const paints = performance.getEntriesByType('paint')
    const resources = performance.getEntriesByType('resource').map((entry) => ({
      name: entry.name.replace(location.origin, ''),
      initiator: entry.initiatorType,
      transferSize: entry.transferSize,
      encodedBodySize: entry.encodedBodySize,
      decodedBodySize: entry.decodedBodySize,
      duration: Math.round(entry.duration),
    }))
    return {
      domContentLoaded: Math.round(nav?.domContentLoadedEventEnd ?? 0),
      load: Math.round(nav?.loadEventEnd ?? 0),
      responseEnd: Math.round(nav?.responseEnd ?? 0),
      fcp: Math.round(paints.find((paint) => paint.name === 'first-contentful-paint')?.startTime ?? 0),
      longTasks: window.__longTasks ?? [],
      resources,
    }
  })
  const sum = (items, key) => items.reduce((total, item) => total + (item[key] || 0), 0)
  const scripts = metrics.resources.filter((item) => item.name.endsWith('.js'))
  const styles = metrics.resources.filter((item) => item.name.endsWith('.css'))
  const summary = {
    run,
    target: TARGET,
    wallMs: Date.now() - started,
    appMountedAt: Math.round(appMountedAt),
    fcp: metrics.fcp,
    domContentLoaded: metrics.domContentLoaded,
    load: metrics.load,
    resourceCount: metrics.resources.length,
    jsCount: scripts.length,
    jsTransferBytes: sum(scripts, 'transferSize'),
    jsDecodedBytes: sum(scripts, 'decodedBodySize'),
    cssCount: styles.length,
    cssTransferBytes: sum(styles, 'transferSize'),
    cssDecodedBytes: sum(styles, 'decodedBodySize'),
    totalTransferBytes: sum(metrics.resources, 'transferSize'),
    longTaskCount: metrics.longTasks.length,
    longTaskTotalMs: Math.round(metrics.longTasks.reduce((total, task) => total + task.duration, 0)),
    resources: metrics.resources.map((item) => ({ name: item.name, transferSize: item.transferSize, decodedBodySize: item.decodedBodySize, duration: item.duration })),
  }
  results.push(summary)
  await context.close()
}
await browser.close()
await new Promise((resolveClose) => server.close(resolveClose))
const report = { generatedAt: new Date().toISOString(), base: BASE, target: TARGET, runs: results }
if (OUT) {
  const outFile = resolve(process.cwd(), OUT)
  mkdirSync(dirname(outFile), { recursive: true })
  writeFileSync(outFile, JSON.stringify(report, null, 2))
}
for (const item of results) {
  console.log(JSON.stringify({
    target: item.target, run: item.run, appMountedAtMs: item.appMountedAt, fcpMs: item.fcp,
    domContentLoadedMs: item.domContentLoaded, loadMs: item.load, resources: item.resourceCount,
    jsCount: item.jsCount, jsTransferKB: Math.round(item.jsTransferBytes / 1024), jsDecodedKB: Math.round(item.jsDecodedBytes / 1024),
    cssCount: item.cssCount, cssTransferKB: Math.round(item.cssTransferBytes / 1024), cssDecodedKB: Math.round(item.cssDecodedBytes / 1024),
    totalTransferKB: Math.round(item.totalTransferBytes / 1024), longTasks: item.longTaskCount, longTaskTotalMs: item.longTaskTotalMs,
  }))
}
