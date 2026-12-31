/** 单元测试：src/utils/storage.ts —— 隐私模式与配额异常必须被兜住 */
import { describe, expect, it, vi } from 'vitest'
import {
  readJson,
  readText,
  removeKey,
  removeKeysWithPrefix,
  writeJson,
  writeText,
} from '@/utils/storage'
import { clearSearchHistoryStorage, searchHistoryKey } from '@/utils/storageKeys'

describe('readJson / writeJson', () => {
  it('写入后能读回同一个对象', () => {
    expect(writeJson('k', { a: 1, b: [2, 3] })).toBe(true)
    expect(readJson('k', null)).toEqual({ a: 1, b: [2, 3] })
  })

  it('键不存在时返回 fallback', () => {
    expect(readJson('missing', { fallback: true })).toEqual({ fallback: true })
  })

  it('存量数据不是合法 JSON 时返回 fallback 而不是抛错', () => {
    localStorage.setItem('bad', '{not json')
    expect(readJson('bad', [])).toEqual([])
  })

  it('写入失败（配额已满）时返回 false 而不是抛错', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    expect(writeJson('k', { a: 1 })).toBe(false)
    spy.mockRestore()
  })
})

describe('readText / writeText', () => {
  it('字符串读写往返', () => {
    expect(writeText('t', 'hello')).toBe(true)
    expect(readText('t')).toBe('hello')
  })

  it('不存在时返回 fallback', () => {
    expect(readText('nope', 'def')).toBe('def')
  })

  it('读取抛错（隐私模式）时返回 fallback', () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(readText('x', 'def')).toBe('def')
    spy.mockRestore()
  })
})

describe('removeKey', () => {
  it('删除后读不到', () => {
    writeText('r', 'v')
    removeKey('r')
    expect(readText('r', '')).toBe('')
  })

  it('删除不存在的键不抛错', () => {
    expect(() => removeKey('never')).not.toThrow()
  })

  it('removeKeysWithPrefix 只删除匹配前缀的键', () => {
    localStorage.setItem('history.1', 'a')
    localStorage.setItem('history.2', 'b')
    localStorage.setItem('other', 'c')
    removeKeysWithPrefix('history.')
    expect(localStorage.getItem('history.1')).toBeNull()
    expect(localStorage.getItem('history.2')).toBeNull()
    expect(localStorage.getItem('other')).toBe('c')
  })

  it('removeKeysWithPrefix 在存储异常时静默兜住', () => {
    const spy = vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(() => removeKeysWithPrefix('x')).not.toThrow()
    spy.mockRestore()
  })
})

describe('searchHistoryKey / clearSearchHistoryStorage', () => {
  it('按用户 id 生成命名空间键，未登录用基础键', () => {
    expect(searchHistoryKey(1)).toBe('insight-web.search.history.1')
    expect(searchHistoryKey('alice')).toBe('insight-web.search.history.alice')
    expect(searchHistoryKey(null)).toBe('insight-web.search.history')
    expect(searchHistoryKey(undefined)).toBe('insight-web.search.history')
    expect(searchHistoryKey('')).toBe('insight-web.search.history')
  })

  it('清空所有用户命名空间与旧设备级历史', () => {
    localStorage.setItem('insight-web.search.history', '["legacy"]')
    localStorage.setItem(searchHistoryKey(1), '["a"]')
    localStorage.setItem(searchHistoryKey(2), '["b"]')
    localStorage.setItem('insight-web.auth.token', 'keep')
    clearSearchHistoryStorage()
    expect(localStorage.getItem('insight-web.search.history')).toBeNull()
    expect(localStorage.getItem(searchHistoryKey(1))).toBeNull()
    expect(localStorage.getItem(searchHistoryKey(2))).toBeNull()
    expect(localStorage.getItem('insight-web.auth.token')).toBe('keep')
  })
})
