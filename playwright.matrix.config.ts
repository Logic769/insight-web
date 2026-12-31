import { defineConfig } from '@playwright/test'

// WP11 client matrix: same Vite/API mock isolation as the P0 suite, but across real
// Chrome/Edge channels, desktop viewports, effective OS zoom (viewport + DPR) and mobile.
for (const key of Object.keys(process.env)) {
  if (/^(http|https|all|no)_proxy$/i.test(key) || /^node_use_env_proxy$/i.test(key)) {
    delete process.env[key]
  }
}

// MockApi's origin guard is keyed to E2E_PORT (default 4317); keep matrix runs isolated by time, not port.
const port = Number(process.env.E2E_PORT ?? 4317)
const baseURL = `http://127.0.0.1:${port}`

const CORE_GREP =
  '\\[(?:MATRIX|A01|A11|A12|B01|B03|C01|C06|D01|D11|E02|E06|E09|E13|F01|F07|F13|F15|G01|G08|G09|G11a|G12|WP7(?:-STATE)?)\\]'

interface Cell {
  id: string
  viewport: { width: number; height: number }
  dpr: number
  zoom: string
  primary: boolean
}

// Zoom cells model OS/browser scaling of a 1440x900 display: CSS viewport shrinks by
// the scale factor while the backing store keeps 1440x900 physical pixels.
const CELLS: Cell[] = [
  {
    id: 'desktop-1440x900',
    viewport: { width: 1440, height: 900 },
    dpr: 1,
    zoom: '100%',
    primary: true,
  },
  {
    id: 'desktop-1920x1080',
    viewport: { width: 1920, height: 1080 },
    dpr: 1,
    zoom: '100%',
    primary: false,
  },
  {
    id: 'desktop-2560x1440',
    viewport: { width: 2560, height: 1440 },
    dpr: 1,
    zoom: '100%',
    primary: false,
  },
  {
    id: 'zoom125-1440x900',
    viewport: { width: 1152, height: 720 },
    dpr: 1.25,
    zoom: '125%',
    primary: false,
  },
  {
    id: 'zoom150-1440x900',
    viewport: { width: 960, height: 600 },
    dpr: 1.5,
    zoom: '150%',
    primary: false,
  },
  {
    id: 'mobile-390x844',
    viewport: { width: 390, height: 844 },
    dpr: 3,
    zoom: '100%',
    primary: false,
  },
]

const BROWSERS = [
  { label: 'chrome', channel: 'chrome' },
  { label: 'edge', channel: 'msedge' },
]

const sharedUse = {
  baseURL,
  headless: true,
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  trace: 'retain-on-failure' as const,
  screenshot: 'only-on-failure' as const,
  video: 'off' as const,
  launchOptions: { args: ['--no-proxy-server', '--disable-background-networking'] },
}

export default defineConfig({
  testDir: './e2e',
  testMatch: ['**/*.spec.ts', '**/*.matrix.ts'],
  outputDir: 'e2e/.artifacts-matrix',
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS ?? 4),
  // The shared acceptance host runs other heavy workloads; one retry plus a wider
  // expect timeout keeps real browser-matrix results from flaking on CPU starvation.
  retries: Number(process.env.E2E_RETRIES ?? 1),
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['json', { outputFile: 'e2e/.artifacts-matrix/results.json' }]],
  use: sharedUse,
  projects: BROWSERS.flatMap((browser) =>
    CELLS.map((cell) => ({
      name: `${browser.label}-${cell.id}`,
      metadata: {
        matrix: {
          browser: browser.label,
          channel: browser.channel,
          viewport: cell.viewport,
          deviceScaleFactor: cell.dpr,
          zoom: cell.zoom,
          primary: cell.primary,
        },
      },
      grep: cell.primary ? undefined : new RegExp(CORE_GREP),
      use: {
        ...sharedUse,
        channel: browser.channel,
        viewport: cell.viewport,
        deviceScaleFactor: cell.dpr,
      },
    })),
  ),
  webServer: {
    command: `npm run dev -- --port ${port} --strictPort --host 127.0.0.1`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { ...process.env, NODE_ENV: 'development' },
  },
})
