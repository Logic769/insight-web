/**
 * 密码复杂度规则（与后端 app/auth.py password_policy_error 保持一致）。
 *
 * Python 的 islower()/isupper()/isdigit()/isalnum() 按 Unicode 字符类别判断：
 * 中文字符在 isalnum 里为真（不算特殊字符），É 这类大写字母也算大写。
 * 这里用 Unicode 属性类正则复刻，避免「前端全绿提交却被后端 400」或反过来。
 */

export interface PasswordRule {
  label: string
  ok: boolean
}

export function passwordRules(value: string): PasswordRule[] {
  return [
    { label: '至少 8 位', ok: value.length >= 8 },
    { label: '包含大写字母', ok: /\p{Lu}/u.test(value) },
    { label: '包含小写字母', ok: /\p{Ll}/u.test(value) },
    { label: '包含数字', ok: /\p{Nd}/u.test(value) },
    { label: '包含特殊字符', ok: /[^\p{L}\p{N}]/u.test(value) },
  ]
}

/** 返回第一条不满足的规则文案；全部满足返回 null */
export function passwordPolicyError(value: string): string | null {
  const failed = passwordRules(value).find((rule) => !rule.ok)
  return failed ? `密码必须满足：${failed.label}` : null
}
