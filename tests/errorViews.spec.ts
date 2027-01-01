import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import ForbiddenView from '@/views/ForbiddenView.vue'
import NotFoundView from '@/views/NotFoundView.vue'

const Blank = { template: '<div />' }

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'home', component: Blank },
      { path: '/admin', name: 'admin', component: Blank },
      { path: '/403', name: 'forbidden', component: Blank },
      { path: '/:pathMatch(.*)*', name: 'not-found', component: Blank },
    ],
  })
}

describe('错误页静态审查修复：h1 语义与直达 403 返回 fallback', () => {
  it('403 使用 h1 标题；直达无站内历史时返回按钮回退首页', async () => {
    const router = makeRouter()
    await router.replace('/403?from=/admin')
    await router.isReady()
    const wrapper = mount(ForbiddenView, { global: { plugins: [router] } })
    expect(wrapper.find('h1').text()).toContain('403')
    expect(wrapper.text()).toContain('/admin')
    const back = wrapper.findAll('button').find((node) => node.text().includes('返回上一页'))!
    await back.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    wrapper.unmount()
  })

  it('有站内历史时 403 返回上一页回到原路由', async () => {
    const router = makeRouter()
    await router.replace('/admin')
    await router.push('/403?from=/admin')
    await router.isReady()
    window.history.replaceState({ back: '/admin' }, '')
    try {
      const wrapper = mount(ForbiddenView, { global: { plugins: [router] } })
      const back = wrapper.findAll('button').find((node) => node.text().includes('返回上一页'))!
      await back.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.path).toBe('/admin')
      wrapper.unmount()
    } finally {
      window.history.replaceState(null, '')
    }
  })

  it('404 页面使用 h1 标题并保留回首页入口', async () => {
    const router = makeRouter()
    await router.replace('/missing-page')
    await router.isReady()
    const wrapper = mount(NotFoundView, { global: { plugins: [router] } })
    expect(wrapper.find('h1').text()).toBe('404')
    expect(wrapper.text()).toContain('找不到页面')
    const home = wrapper.findAll('button').find((node) => node.text().includes('回首页'))!
    await home.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/')
    wrapper.unmount()
  })
})
