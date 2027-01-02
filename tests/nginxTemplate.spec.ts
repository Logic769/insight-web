import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 生产 Nginx 模板回归：上游 X-API-Key 必须「客户端带了就透传；带 Authorization
 * 的请求绝不注入服务 key；只有既无 Authorization 也无 X-API-Key 时才回落到
 * 部署配置的 INSIGHT_API_KEY（官方 compose 默认留空）。旧写法无条件
 * proxy_set_header X-API-Key "${INSIGHT_API_KEY}" 在未注入服务 key 时会把
 * 客户端带来的头覆盖成空串；而按 X-API-Key 为空就补服务 key 会让过期/伪造
 * Bearer 的浏览器请求获得服务级权限。
 */
const templatePath = resolve(process.cwd(), 'deploy/nginx.conf.template')
const template = readFileSync(templatePath, 'utf-8')
const compose = readFileSync(resolve(process.cwd(), 'docker-compose.yml'), 'utf-8')
/** 去掉整行注释后再做指令级断言，避免注释里引用旧写法导致误报。 */
const directives = template
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n')
const composeDirectives = compose
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n')

/** 模拟官方 nginx 镜像入口脚本的 envsubst：只替换 ${VAR}，保留 $http_* 等 Nginx 变量。 */
function render(env: Record<string, string>): string {
  return template.replace(/\$\{([A-Z0-9_]+)\}/g, (match, name: string) =>
    name in env ? env[name] : match,
  )
}

/** 轻量 Nginx 配置块结构检查：忽略引号内文本与 # 注释，括号必须配对且深度不为负。 */
function assertBalancedBlocks(source: string): number {
  let depth = 0
  let topLevelBlocks = 0
  for (const rawLine of source.split('\n')) {
    let inSingle = false
    let inDouble = false
    let escaped = false
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i]
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\' && (inSingle || inDouble)) {
        escaped = true
        continue
      }
      if (!inDouble && ch === "'") {
        inSingle = !inSingle
        continue
      }
      if (!inSingle && ch === '"') {
        inDouble = !inDouble
        continue
      }
      if (inSingle || inDouble) continue
      if (ch === '#') break
      if (ch === '{') {
        if (depth === 0) topLevelBlocks += 1
        depth += 1
      } else if (ch === '}') {
        depth -= 1
        if (depth < 0) throw new Error('unexpected "}" at top level')
      }
    }
    if (inSingle || inDouble) throw new Error('unterminated quote in rendered config')
  }
  if (depth !== 0) throw new Error(`unbalanced braces: depth=${depth}`)
  return topLevelBlocks
}

describe('nginx.conf.template X-API-Key 透传', () => {
  it('渲染后的配置花括号平衡且顶层块结构完整（防止孤立 } 导致 Nginx 启动失败）', () => {
    const noKey = render({ SERVER_NAME: 'localhost', INSIGHT_API_KEY: '' })
    const withKey = render({ SERVER_NAME: 'localhost', INSIGHT_API_KEY: 'service-key' })
    expect(assertBalancedBlocks(noKey)).toBe(4)
    expect(assertBalancedBlocks(withKey)).toBe(4)
    expect(noKey.match(/\{/g)?.length).toBe(noKey.match(/\}/g)?.length)
    expect(withKey.match(/\{/g)?.length).toBe(withKey.match(/\}/g)?.length)
  })

  it('两个反代 location 都使用条件头而不是写死 ${INSIGHT_API_KEY}', () => {
    expect(directives).not.toMatch(/proxy_set_header\s+X-API-Key\s+"\$\{INSIGHT_API_KEY\}"/)
    const headers = directives.match(/proxy_set_header\s+X-API-Key\s+(\S+);/g) ?? []
    expect(headers).toHaveLength(2)
    for (const line of headers) {
      expect(line).toContain('$insight_api_key_header')
    }
  })

  it('map 仅在既无 Authorization 又无 X-API-Key 时回落，客户端 key 始终透传', () => {
    const rendered = render({ SERVER_NAME: 'localhost', INSIGHT_API_KEY: '' })
    expect(rendered).toMatch(
      /map "\$http_authorization:\$http_x_api_key" \$insight_api_key_header \{\s*"~\^:\$"\s+""\s*;\s*default \$http_x_api_key;\s*\}/,
    )
    // 渲染后不得残留未展开的 ${...} 占位符（$http_* 等 Nginx 变量保留）
    expect(rendered).not.toMatch(/\$\{[A-Z0-9_]+\}/)
  })

  it('部署显式配置 INSIGHT_API_KEY 时只给无 Authorization 且无 key 的请求兜底', () => {
    const rendered = render({ SERVER_NAME: 'localhost', INSIGHT_API_KEY: 'service-key' })
    expect(rendered).toMatch(
      /map "\$http_authorization:\$http_x_api_key" \$insight_api_key_header \{\s*"~\^:\$"\s+"service-key";\s*default \$http_x_api_key;\s*\}/,
    )
    expect(rendered).toContain('proxy_set_header X-API-Key $insight_api_key_header;')
  })

  it('compose 默认使用独立且为空的 WEB_INSIGHT_API_KEY，不复用后端 INSIGHT_API_KEY', () => {
    expect(composeDirectives).toMatch(/INSIGHT_API_KEY:\s+\$\{WEB_INSIGHT_API_KEY:-\}/)
    expect(composeDirectives).not.toMatch(/INSIGHT_API_KEY:\s+\$\{INSIGHT_API_KEY:-\}/)
  })

  it('显式设置 client_max_body_size 略高于后端 8 MiB，避免默认 1m 过早返回 HTML 413', () => {
    const matches = directives.match(/client_max_body_size\s+([^;]+);/g) ?? []
    expect(matches).toEqual(['client_max_body_size 9m;'])
    // 9m > 8 MiB（8388608 字节），为 API 返回统一 JSON 413 预留余量
    expect(9 * 1024 * 1024).toBeGreaterThan(8 * 1024 * 1024)
    expect(template).toContain('8 MiB')
    expect(template).toContain('JSON 413')
    // 顶层 http 上下文指令不破坏 server/map 块结构
    expect(assertBalancedBlocks(render({ SERVER_NAME: 'localhost', INSIGHT_API_KEY: '' }))).toBe(4)
  })

  it('两个 API 反代 location 的读超时覆盖清单生成长请求（Web 90s / Android 120s 预算）', () => {
    const timeouts = directives.match(/proxy_read_timeout\s+([^;]+);/g) ?? []
    expect(timeouts).toHaveLength(2)
    for (const line of timeouts) {
      // 后端 LLM_TIMEOUT 默认 60s 且清单生成同步执行；60s 会在客户端预算前返回 504
      expect(line).toBe('proxy_read_timeout 125s;')
    }
    // 两处分别属于 /insight/api/ 与 /api/ 反代块
    const apiBlocks = directives
      .split(/\n\s*\n/)
      .filter((block) => block.includes('location') && block.includes('proxy_pass'))
    expect(apiBlocks).toHaveLength(2)
    for (const block of apiBlocks) {
      expect(block).toContain('proxy_read_timeout 125s;')
    }
  })
})
