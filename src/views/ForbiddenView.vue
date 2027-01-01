<script setup lang="ts">
/**
 * 403 无权限页（规范 2.2.1（四）6：无权限路由自动跳转 403 页面）。
 */
import { useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()

const from = typeof route.query.from === 'string' ? route.query.from : ''

/** 直达 /403 时没有站内历史可退：回退到首页，避免返回按钮失效 */
function goBack(): void {
  const routerBack = (router.options.history.state as { back?: string | null }).back
  const browserBack =
    typeof window !== 'undefined'
      ? (window.history.state as { back?: string | null } | null)?.back
      : null
  if (routerBack || browserBack) router.back()
  else void router.replace('/')
}
</script>

<template>
  <section class="forbidden">
    <el-result icon="warning">
      <template #title>
        <h1 class="forbidden__title">403 · 无访问权限</h1>
      </template>
      <template #sub-title>
        当前账号没有访问该页面的权限<template v-if="from">（{{ from }}）</template>。
      </template>
      <template #extra>
        <el-button @click="goBack">返回上一页</el-button>
        <el-button type="primary" @click="router.push('/')">回到首页</el-button>
      </template>
    </el-result>
  </section>
</template>

<style scoped>
.forbidden {
  padding: var(--space-10) var(--space-4);
  text-align: center;
}

.forbidden__title {
  margin: 0;
  font-size: var(--font-size-h1);
  line-height: var(--line-height-heading);
  color: var(--color-text);
}
</style>
