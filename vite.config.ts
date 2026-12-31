import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // 第三个参数传 '' 表示读取所有变量（含不带 VITE_ 前缀的服务端变量）
  const env = loadEnv(mode, process.cwd(), '')

  // 后端地址只在开发服务器侧使用，不会打进前端产物
  const apiTarget = env.INSIGHT_API_URL || 'http://127.0.0.1:8020'
  const apiKey = env.INSIGHT_API_KEY || ''

  return {
    // 部署到子路径（如 https://logic769.xyz/insight/）时由构建参数注入；默认根路径。
    base: env.VITE_BASE || '/',
    plugins: [
      vue(),
      // Element Plus 按需引入：模板里的 <el-*> 与脚本里的 ElMessage 自动导入，样式随组件注入。
      AutoImport({ resolvers: [ElementPlusResolver()] }),
      Components({ resolvers: [ElementPlusResolver()] }),
    ],

    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },

    server: {
      port: 5173,
      open: false,
      // 代理：浏览器请求 /api/* -> 开发服务器转发到后端，绕开 CORS
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          // /api/v1/search -> /v1/search
          rewrite: (path) => path.replace(/^\/api/, ''),
          // 如果后端配置了 INSIGHT_API_KEY，由代理注入请求头，密钥不进浏览器
          ...(apiKey ? { headers: { 'X-API-Key': apiKey } } : {}),
        },
      },
    },

    build: {
      outDir: 'dist',
      sourcemap: false,
      // 大于 500KB 的 chunk 才警告
      chunkSizeWarningLimit: 500,
      rollupOptions: {
        output: {
          // Vite 8 底层是 Rolldown，manualChunks 只支持函数形式。
          // 把体积大的第三方库单独拆包，利用浏览器缓存。
          manualChunks(id: string) {
            if (!/[\\/]node_modules[\\/]/.test(id)) return undefined
            // WP7：Element Plus 不再强制合并成一个全量 chunk。按需解析器已按路由引入组件，
            // 交给构建器把「多路由共用」的少量组件留在共享 chunk、其余随路由 chunk 按需加载，
            // 避免登录/首页预载管理台与详情页才用到的组件和样式。
            // 仅把首屏之外的大依赖各自成块，防止 echarts 与 markdown-it 合并后互相拖累：
            if (/[\\/]node_modules[\\/](echarts|zrender)[\\/]/.test(id)) return 'echarts'
            if (
              /[\\/]node_modules[\\/](markdown-it|linkify-it|mdurl|uc\.micro|punycode)[\\/]/.test(
                id,
              )
            ) {
              return 'markdown-it'
            }
            if (/[\\/]node_modules[\\/]axios[\\/]/.test(id)) return 'axios'
            if (/[\\/]node_modules[\\/](vue|@vue|pinia|vue-router)[\\/]/.test(id)) return 'vue'
            return undefined
          },
        },
      },
    },
  }
})
