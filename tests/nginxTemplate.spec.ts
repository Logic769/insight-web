import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 生产 Nginx 模板回归：上游 X-API-Key 必须「客户端带了就透传，没带才用部署配置的
 * INSIGHT_API_KEY 兜底」。旧写法无条件 proxy_set_header X-API-Key "${INSIGHT_API_KEY}"，
 * 在未注入服务 key 时会把客户端带来的头覆盖成空串，经 Nginx 用 X-API-Key 调用一律 401。
 */
const templatePath = resolve(process.cwd(), 'deploy/nginx.conf.template')
const template = readFileSync(templatePath, 'utf-8')
/** 去掉整行注释后再做指令级断言，避免注释里引用旧写法导致误报。 */
const directives = template
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n')

/** 模拟官方 nginx 镜像入口脚本的 envsubst：只替换 ${VAR}，保留 $http_* 等 Nginx 变量。 */
function render(env: Record<string, string>): string {
  return template.replace(/\$\{([A-Z0-9_]+)\}/g, (match, name: string) =>
    name in env ? env[name] : match,
  )
}

describe('nginx.conf.template X-API-Key 透传', () => {
  it('两个反代 location 都使用条件头而不是写死 ${INSIGHT_API_KEY}', () => {
    expect(directives).not.toMatch(/proxy_set_header\s+X-API-Key\s+"\$\{INSIGHT_API_KEY\}"/)
    const headers = directives.match(/proxy_set_header\s+X-API-Key\s+(\S+);/g) ?? []
    expect(headers).toHaveLength(2)
    for (const line of headers) {
      expect(line).toContain('$insight_api_key_header')
    }
  })

  it('map 在未注入服务 key 时透传客户端 X-API-Key，空请求头回落为空串', () => {
    const rendered = render({ SERVER_NAME: 'localhost', INSIGHT_API_KEY: '' })
    expect(rendered).toMatch(
      /map \$http_x_api_key \$insight_api_key_header \{\s*""\s+"";\s*default \$http_x_api_key;\s*\}/,
    )
    // 渲染后不得残留未展开的 ${...} 占位符（$http_x_api_key 等 Nginx 变量保留）
    expect(rendered).not.toMatch(/\$\{[A-Z0-9_]+\}/)
  })

  it('部署配置了 INSIGHT_API_KEY 时，未带头的请求回落为服务 key', () => {
    const rendered = render({ SERVER_NAME: 'localhost', INSIGHT_API_KEY: 'service-key' })
    expect(rendered).toMatch(
      /map \$http_x_api_key \$insight_api_key_header \{\s*""\s+"service-key";\s*default \$http_x_api_key;\s*\}/,
    )
    expect(rendered).toContain('proxy_set_header X-API-Key $insight_api_key_header;')
  })
})
