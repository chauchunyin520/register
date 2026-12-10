<script setup lang="ts">
const route = useRoute()
const { mode: themeMode, init: initTheme, cycle: cycleTheme } = useTheme()
onMounted(initTheme)

async function logout() {
  await $fetch('/api/admin/logout', { method: 'POST' })
  await navigateTo('/')
}

const links = [
  { to: '/admin', label: '總覽', icon: '🏠' },
  { to: '/admin/events', label: '活動管理', icon: '🎪' },
  { to: '/admin/checkin', label: '簽到', icon: '📷' },
  { to: '/door', label: '門口簽到', icon: '🚪' },
  { to: '/admin/live', label: '即時簽到', icon: '📡' },
  { to: '/admin/stats', label: '參加者統計', icon: '📊' },
  { to: '/admin/registrations', label: '報名名單', icon: '📋' },
  { to: '/admin/audit', label: '操作記錄', icon: '📝' }
]
function active(to: string) {
  return to === '/admin' ? route.path === '/admin' : route.path.startsWith(to)
}
</script>

<template>
  <div class="admin-shell">
    <aside class="admin-sidebar">
      <NuxtLink to="/" class="logo side-logo"><span class="dot" />活動報名</NuxtLink>
      <nav class="side-nav">
        <NuxtLink v-for="l in links" :key="l.to" :to="l.to" :class="{ active: active(l.to) }">
          <span class="side-icon">{{ l.icon }}</span>{{ l.label }}
        </NuxtLink>
      </nav>
      <div class="side-foot">
        <a href="#" @click.prevent="cycleTheme">{{ themeMode === 'dark' ? '☀️ 淺色模式' : themeMode === 'light' ? '🌓 跟隨系統' : '🌙 深色模式' }}</a>
        <NuxtLink to="/">← 返回前台</NuxtLink>
        <a href="#" @click.prevent="logout">登出</a>
      </div>
    </aside>
    <div class="admin-content">
      <slot />
    </div>
  </div>
</template>
