/** 给正文 HTML 里的图片补懒加载/异步解码属性（已有显式属性不覆盖；不伪造宽高，保留原有布局语义）。 */
export function enhanceLazyImages(html: string): string {
  if (!html) return html
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    let next = tag
    if (!/\bloading\s*=/i.test(next)) {
      next = next.replace(/<img\b/i, '<img loading="lazy"')
    }
    if (!/\bdecoding\s*=/i.test(next)) {
      next = next.replace(/<img\b/i, '<img decoding="async"')
    }
    return next
  })
}
