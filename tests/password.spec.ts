import { describe, expect, it } from 'vitest'
import { passwordPolicyError, passwordRules } from '@/utils/password'

describe('passwordRules', () => {
  it('按长度/大写/小写/数字/特殊字符逐项判定', () => {
    const strong = passwordRules('Abcd1234!')
    expect(strong.every((rule) => rule.ok)).toBe(true)
    expect(strong.map((rule) => rule.label)).toEqual([
      '至少 8 位',
      '包含大写字母',
      '包含小写字母',
      '包含数字',
      '包含特殊字符',
    ])
    const weak = passwordRules('abc')
    expect(weak.find((rule) => rule.label === '至少 8 位')?.ok).toBe(false)
    expect(weak.find((rule) => rule.label === '包含大写字母')?.ok).toBe(false)
    expect(weak.find((rule) => rule.label === '包含小写字母')?.ok).toBe(true)
    expect(weak.find((rule) => rule.label === '包含数字')?.ok).toBe(false)
    expect(weak.find((rule) => rule.label === '包含特殊字符')?.ok).toBe(false)
  })

  it('中文按 Unicode 字母处理，不算特殊字符；É 算大写字母', () => {
    const chinese = passwordRules('中文密码abc123')
    expect(chinese.find((rule) => rule.label === '包含特殊字符')?.ok).toBe(false)
    const accented = passwordRules('Éabcd1234')
    expect(accented.find((rule) => rule.label === '包含大写字母')?.ok).toBe(true)
  })
})

describe('passwordPolicyError', () => {
  it('全部满足返回 null', () => {
    expect(passwordPolicyError('Abcd1234!')).toBeNull()
  })

  it('返回第一条不满足的规则文案', () => {
    expect(passwordPolicyError('abc')).toBe('密码必须满足：至少 8 位')
    expect(passwordPolicyError('abcdefgh')).toBe('密码必须满足：包含大写字母')
    expect(passwordPolicyError('ABCDEFGH')).toBe('密码必须满足：包含小写字母')
    expect(passwordPolicyError('Abcdefgh')).toBe('密码必须满足：包含数字')
    expect(passwordPolicyError('Abcd1234')).toBe('密码必须满足：包含特殊字符')
  })
})
