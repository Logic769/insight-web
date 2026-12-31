import { defineConfig } from '@playwright/test'

// E2E must never touch real services: drop every proxy variable (both cases) so
// Chromium, Vite and Node talk to 127.0.0.1 directly.
for (const key of Object.keys(process.env)) {
  if (/^(http|https|all|no)_proxy$/i.test(key) || /^node_use_env_proxy$/i.test(key)) {
    delete process.env[key]
  }
}

const port = Number(process.env.E2E_PORT ?? 4317)
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  // 状态矩阵截图需要 playwright.matrix.config.ts 的项目元数据（桌面/移动/宽屏/缩放）
  testIgnore: ['**/wp7-states.spec.ts'],
  outputDir: 'e2e/.artifacts',
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 4),
  retries: 0,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: [['list'], ['json', { outputFile: 'e2e/.artifacts/results.json' }]],
  use: {
    baseURL,
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: true,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    launchOptions: { args: ['--no-proxy-server', '--disable-background-networking'] },
  },
  webServer: {
    command: `npm run dev -- --port ${port} --strictPort --host 127.0.0.1`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { ...process.env, NODE_ENV: 'development' },
  },
})
