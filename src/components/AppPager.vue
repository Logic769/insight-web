<!--
  分页控件（Element Plus 版）。
  规范 2.2.1（二）模块三（4）：后端分页，支持切换每页条数（10/20/50）。
  对外 props/events 与原实现一致，调用点不用改。
-->
<script setup lang="ts">
import { computed } from 'vue'
import { formatTotalLabel } from '@/utils/pagination'

const props = withDefaults(
  defineProps<{
    page: number
    totalPages: number
    /** 每页条数；不传则不显示切换器 */
    pageSize?: number
    /** 可选的每页条数档位 */
    pageSizeOptions?: readonly number[]
    /** 总条数，用于右侧“共 N 条” */
    total?: number
    /** WP9 分页口径：lower_bound 时不渲染“共 N 条”而显示“至少 N 条” */
    totalScope?: 'exact' | 'lower_bound'
    /** 下界且服务端还有更多时，至少允许再翻一页 */
    hasMore?: boolean
  }>(),
  {
    pageSize: undefined,
    pageSizeOptions: () => [10, 20, 50],
    total: undefined,
    totalScope: undefined,
    hasMore: false,
  },
)

const emit = defineEmits<{
  (e: 'update:page', value: number): void
  (e: 'update:pageSize', value: number): void
}>()

const effectiveTotalPages = computed(() => {
  const base = Math.max(1, props.totalPages)
  return base + (props.hasMore && props.totalScope !== 'exact' ? 1 : 0)
})
const fallbackTotal = computed(() => {
  if (props.total !== undefined) return props.total
  if (effectiveTotalPages.value <= 0) return 0
  return effectiveTotalPages.value * (props.pageSize ?? 10)
})
const paginationTotal = computed(() => {
  if (props.totalScope === 'exact') return fallbackTotal.value
  // 下界/缺失口径时 Element Plus 页数按“至少可浏览页数”渲染，具体条数由自定义文案说明
  return effectiveTotalPages.value * (props.pageSize ?? 10)
})
const layout = computed(() =>
  props.totalScope !== 'exact'
    ? props.pageSize
      ? 'sizes, prev, pager, next'
      : 'prev, pager, next'
    : props.pageSize
      ? 'total, sizes, prev, pager, next'
      : 'total, prev, pager, next',
)
const sizes = computed(() => [...props.pageSizeOptions])

function changePage(value: number): void {
  if (value >= 1 && value <= effectiveTotalPages.value && value !== props.page) {
    emit('update:page', value)
  }
}

function changeSize(value: number): void {
  if (!Number.isFinite(value) || value <= 0) return
  emit('update:pageSize', value)
  // 切换每页条数后原页码可能越界：调用方若未把 page 复位，这里补一次回第 1 页
  if (props.page > 1 && props.total !== undefined) {
    const nextPages =
      Math.max(1, Math.ceil(props.total / value)) +
      (props.hasMore && props.totalScope !== 'exact' ? 1 : 0)
    if (props.page > nextPages) emit('update:page', 1)
  }
}
</script>

<template>
  <nav v-if="effectiveTotalPages > 1 || pageSize" class="pager" aria-label="分页">
    <span v-if="totalScope !== 'exact' && total !== undefined" class="pager__lower-bound">
      {{ formatTotalLabel(total, totalScope) }}
    </span>
    <span class="pager__summary">第 {{ page }} / {{ effectiveTotalPages }} 页</span>
    <el-pagination
      background
      :current-page="page"
      :page-size="pageSize ?? 10"
      :page-sizes="sizes"
      :total="paginationTotal"
      :layout="layout"
      :pager-count="5"
      @current-change="changePage"
      @size-change="changeSize"
    />
  </nav>
</template>

<style scoped>
.pager {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-6);
  padding-top: var(--space-4);
  border-top: 1px solid var(--color-split);
}

.pager :deep(.el-pagination) {
  width: 100%;
  justify-content: flex-end;
  row-gap: var(--space-2);
}

.pager :deep(.el-pagination__total) {
  margin-right: auto;
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

.pager__lower-bound {
  color: var(--color-text-muted);
  font-size: var(--font-size-xs);
}

@media (max-width: 768px) {
  .pager__summary {
    width: 100%;
    text-align: center;
  }

  .pager :deep(.el-pagination) {
    flex-wrap: wrap;
    justify-content: center;
    column-gap: var(--space-1);
    row-gap: var(--space-2);
  }

  .pager :deep(.el-pagination__total),
  .pager :deep(.el-pagination__sizes) {
    flex: 1 0 100%;
    justify-content: center;
    margin-right: 0;
    margin-left: 0;
  }

  .pager :deep(.el-pager) {
    flex-wrap: wrap;
    justify-content: center;
    max-width: 100%;
  }

  .pager :deep(.el-pager li),
  .pager :deep(.btn-prev),
  .pager :deep(.btn-next) {
    min-width: 26px;
  }
}
</style>
