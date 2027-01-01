import { defineConfig } from '@playwright/test'

/**
 * 真实隔离后端 P0 E2E 配置（显式 opt-in，默认不随 mock 套件执行）。
 * 安全门：必须同时设置 REAL_E2E_ACK_ISOLATED=1 且后端只允许 127.0.0.1/localhost。
 * 用法：
 *   REAL_E2E_ACK_ISOLATED=1 REAL_E2E_BACKEND_URL=http://127.0.0.1:18080 \
 *   REAL_E2E_USERNAME=... REAL_E2E_PASSWORD=... \
 *   npx playwright test -c playwright.real.config.ts
 */
for (const key of Object.keys(process.env)) {
  if (/^(http|https|all|no)_proxy$/i.test(key) || /^node_use_env_proxy$/i.test(key))
    delete process.env[key]
}

const backend = process.env.REAL_E2E_BACKEND_URL ?? ''
const ack = process.env.REAL_E2E_ACK_ISOLATED === '1'
if (!ack)
  throw new Error(
    'Refusing to run real-backend E2E: set REAL_E2E_ACK_ISOLATED=1 after confirming isolated temp DB/user',
  )
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(backend)) {
  throw new Error(
    'REAL_E2E_BACKEND_URL must be loopback http://127.0.0.1:<port> (never production)',
  )
}
const port = Number(process.env.REAL_E2E_PORT ?? 4319)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './e2e/real-backend',
  testMatch: '**/*.real.ts',
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [['list'], ['json', { outputFile: 'e2e/.artifacts/real-backend-results.json' }]],
  use: {
    baseURL,
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: true,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--no-proxy-server', '--disable-background-networking'] },
  },
  webServer: {
    command: `npm run dev -- --port ${port} --strictPort --host 127.0.0.1`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      VITE_API_BASE_URL: '/api',
      INSIGHT_API_URL: backend,
    },
  },
})
