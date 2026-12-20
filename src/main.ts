import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './router'
import { removeKey } from './utils/storage'
import { LEGACY_STORAGE_KEYS } from './utils/storageKeys'
import './styles/main.css'
import './styles/element.css'

// 收藏 / 浏览历史 / 个性化设置已迁到后端接口，清掉旧版遗留的本地副本
for (const key of LEGACY_STORAGE_KEYS) removeKey(key)

const app = createApp(App)

app.use(createPinia())
app.use(router)

app.mount('#app')
