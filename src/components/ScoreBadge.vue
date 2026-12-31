<!--
  评分徽标（Element Plus 版）。
  规范 2.2.1（二）模块三（3）：0-100 分，颜色分级 绿≥80、黄≥60、红<60。
  价值分档位优先用服务端 value_band，缺失时按 utils/format.ts 的 scoreLevel 回退。
-->
<script setup lang="ts">
import { computed } from 'vue'
import { scoreLevel, scoreToPercent } from '@/utils/format'
import { isValueBand, type ValueBand } from '@/utils/relevance'

const props = withDefaults(
  defineProps<{
    /** 后端给的 0-1 之间的分值（价值分缺失时由调用方回退 relevance_score） */
    score: number | null
    /** 服务端价值档位；传入时优先于按分值分档 */
    band?: ValueBand | null
    /** 是否显示前缀文字 */
    withLabel?: boolean
    /** 前缀文案 */
    label?: string
  }>(),
  { band: null, withLabel: true, label: '价值' },
)

const percent = computed(() => scoreToPercent(props.score))
const level = computed(() => {
  if (isValueBand(props.band)) return props.band
  return percent.value === null ? null : scoreLevel(percent.value)
})
const tagType = computed(() => {
  if (level.value === 'high') return 'success'
  if (level.value === 'medium') return 'warning'
  return 'danger'
})
const levelText = computed(() =>
  level.value === 'high'
    ? '高'
    : level.value === 'medium'
      ? '中'
      : level.value === 'low'
        ? '低'
        : '',
)
</script>

<template>
  <el-tag
    v-if="percent !== null"
    class="score"
    :class="`score--${level}`"
    :type="tagType"
    effect="light"
    round
    size="small"
    :title="`${label} ${percent} 分（${levelText}）`"
  >
    <span v-if="withLabel" class="score__label">{{ label }}</span>
    <span class="score__value num">{{ percent }}</span>
  </el-tag>
</template>

<style scoped>
.score {
  display: inline-flex;
  align-items: baseline;
}

/* el-tag 会把插槽内容再包一层 .el-tag__content，gap 必须加在这一层才生效 */
.score :deep(.el-tag__content) {
  display: inline-flex;
  align-items: baseline;
  gap: var(--space-1);
}

.score__value {
  font-weight: var(--font-weight-bold);
}
</style>
