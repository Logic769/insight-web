/** 给正文 HTML 里的图片补懒加载/异步解码属性（已有显式属性不覆盖；不伪造宽高，保留原有布局语义）。 */
const IMG_OPEN_RE = /<img\b/gi

/** 从 `<img` 之后找到真正结束标签的 `>`：引号内的 `>` 属于属性值，不能提前截断。 */
function findTagEnd(html: string, from: number): number {
  let quote = ''
  for (let i = from; i < html.length; i += 1) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i
    }
  }
  return -1
}

/** 按属性名扫描标签（跳过引号内文本），避免把属性值里的 `loading=` 当成已有属性。 */
function hasAttribute(tag: string, name: string): boolean {
  const len = tag.length
  let i = 4
  while (i < len) {
    while (i < len && /[\s/]/.test(tag[i])) i += 1
    if (i >= len || tag[i] === '>') break
    const nameStart = i
    while (i < len && !/[\s=/>]/.test(tag[i])) i += 1
    const attrName = tag.slice(nameStart, i).toLowerCase()
    while (i < len && /\s/.test(tag[i])) i += 1
    if (tag[i] === '=') {
      i += 1
      while (i < len && /\s/.test(tag[i])) i += 1
      const quote = tag[i]
      if (quote === '"' || quote === "'") {
        i += 1
        while (i < len && tag[i] !== quote) i += 1
        if (i < len) i += 1
      } else {
        while (i < len && !/[\s>]/.test(tag[i])) i += 1
      }
    }
    if (attrName === name) return true
  }
  return false
}

export function enhanceLazyImages(html: string): string {
  if (!html) return html
  let out = ''
  let last = 0
  const re = new RegExp(IMG_OPEN_RE.source, 'gi')
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const start = match.index
    const end = findTagEnd(html, start + match[0].length)
    if (end === -1) break
    const tag = html.slice(start, end + 1)
    let next = tag
    if (!hasAttribute(next, 'loading')) {
      next = next.replace(/^<img\b/i, '<img loading="lazy"')
    }
    if (!hasAttribute(next, 'decoding')) {
      next = next.replace(/^<img\b/i, '<img decoding="async"')
    }
    out += html.slice(last, start) + next
    last = end + 1
    re.lastIndex = last
  }
  if (last === 0) return html
  return out + html.slice(last)
}
