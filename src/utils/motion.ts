/** 是否偏好减少动效：JS 驱动的滚动/图表动画也需要与 CSS 的 prefers-reduced-motion 保持一致。 */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** 目录/锚点滚动行为：减少动效时直接跳转，不做平滑滚动。 */
export function preferredScrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? 'auto' : 'smooth'
}
