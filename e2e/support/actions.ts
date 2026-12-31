import type { Page } from '@playwright/test'
import type { AuthUser } from '../../src/api/auth'
import { tokenForUser } from './data'

export const STORAGE_KEYS = {
  token: 'insight-web.auth.token',
  user: 'insight-web.auth.user',
  lock: 'insight-web.auth.lock',
  historyBase: 'insight-web.search.history',
} as const

export function historyKeyFor(user: AuthUser): string {
  return `${STORAGE_KEYS.historyBase}.${user.id}`
}

/** Seed a fake session (synthetic token/user) via localStorage and open target. */
export async function loginAs(
  page: Page,
  user: AuthUser,
  target = '/',
  extraStorage: Record<string, string> = {},
): Promise<void> {
  if (!page.url().startsWith('http')) await page.goto('/login')
  const token = tokenForUser(user)
  await page.evaluate(
    ({ tokenValue, userValue, extra }) => {
      localStorage.setItem('insight-web.auth.token', tokenValue)
      localStorage.setItem('insight-web.auth.user', JSON.stringify(userValue))
      for (const [key, value] of Object.entries(extra)) localStorage.setItem(key, value)
    },
    { tokenValue: token, userValue: user, extra: extraStorage },
  )
  await page.goto(target)
}

export async function loginViaForm(page: Page, username: string, password: string): Promise<void> {
  await page.locator('#login-username').fill(username)
  await page.locator('#login-password').fill(password)
  await page.locator('.login__submit').click()
}

export async function logoutViaNav(page: Page): Promise<void> {
  await page.locator('.nav__avatar-btn').click()
  await page.getByText('退出登录', { exact: true }).click()
  await page.waitForURL(/\/login/)
}

export async function storageSnapshot(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const snapshot: Record<string, string> = {}
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index)
      if (key) snapshot[key] = localStorage.getItem(key) ?? ''
    }
    return snapshot
  })
}

export async function getStored(page: Page, key: string): Promise<string | null> {
  return page.evaluate((storageKey) => localStorage.getItem(storageKey), key)
}

export async function setStored(page: Page, key: string, value: string): Promise<void> {
  await page.evaluate(
    ({ storageKey, storageValue }) => {
      localStorage.setItem(storageKey, storageValue)
    },
    { storageKey: key, storageValue: value },
  )
}

export async function expectPageHasNoHorizontalOverflow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const root = document.documentElement
    return Math.max(root.scrollWidth, document.body.scrollWidth) - window.innerWidth
  })
}
