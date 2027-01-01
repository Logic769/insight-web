<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()
</script>

<template>
  <section class="nf">
    <el-result icon="info" sub-title="找不到页面">
      <template #title>
        <h1 class="nf__title">404</h1>
      </template>
      <template #extra>
        <p class="nf__path">
          <code>{{ route.fullPath }}</code>
        </p>
        <el-button type="primary" @click="router.push('/')">回首页</el-button>
      </template>
    </el-result>
  </section>
</template>

<style scoped>
.nf {
  padding: var(--space-10) var(--space-4);
  text-align: center;
}

.nf__title {
  margin: 0;
  font-size: var(--font-size-h1);
  line-height: var(--line-height-heading);
  color: var(--color-text);
}

.nf__path {
  margin: 0 0 var(--space-3);
  color: var(--color-text-muted);
}
</style>
