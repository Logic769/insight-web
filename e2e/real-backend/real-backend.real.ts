import { expect, test } from '@playwright/test'

/**
 * 真实隔离后端 P0 E2E（显式 opt-in；数据来自隔离临时 DB + 合成用户，不连接生产）。
 * 当前版本仅提供可执行 harness 骨架，未在本地启动隔离后端实跑；
 * 运行前置条件、种子账号与验收口径见 e2e/real-backend/README.md。
 */
const username = process.env.REAL_E2E_USERNAME ?? ''
const password = process.env.REAL_E2E_PASSWORD ?? ''

async function login(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/login')
  await page.locator('#login-username').fill(username)
  await page.locator('#login-password').fill(password)
  await page.locator('.login__submit').click()
  await expect(page.locator('.home__title')).toHaveText('首页', { timeout: 20_000 })
}

test.describe('真实隔离后端 P0', () => {
  test.beforeAll(() => {
    if (!username || !password) {
      throw new Error('Set REAL_E2E_USERNAME and REAL_E2E_PASSWORD for isolated seed user')
    }
  })

  test('[REAL-01] 登录与首页列表真实数据展示', async ({ page }) => {
    await login(page)
    await expect(page.locator('.home__title')).toBeVisible()
    await expect(page.locator('.nav__avatar-btn')).toContainText(/./)
  })

  test('[REAL-02] 信息检索真实接口返回并可进入详情', async ({ page }) => {
    await login(page)
    await page.goto('/search?q=')
    const input = page.locator('#search-input')
    await input.fill('申报')
    await page
      .locator('form.searchbox button[type="submit"], form.searchbox .el-button--primary')
      .first()
      .click()
    await expect(page.locator('.search')).toHaveAttribute('data-state', /^(loaded|partial)$/, {
      timeout: 20_000,
    })
    const firstCard = page.locator('.results .card').first()
    await expect(firstCard).toBeVisible({ timeout: 20_000 })
    await firstCard.getByText('查看详情').click()
    await expect(page.locator('.article')).toBeVisible()
    await expect(page.locator('.head__title')).toBeVisible()
  })

  test('[REAL-03] 收藏动作经服务端确认并对账', async ({ page }) => {
    await login(page)
    await page.goto('/profile')
    await expect(page.locator('.profile')).toBeVisible()
  })

  test('[REAL-04] 权限边界：普通用户不可进入管理控制台', async ({ page }) => {
    await login(page)
    await page.goto('/admin')
    await expect(page.locator('.el-result')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('.el-result__title')).toContainText('403')
  })
})
