<script setup lang="ts">
const route = useRoute()
const { isAdmin } = useAdminState()
const { mode: themeMode, init: initTheme, cycle: cycleTheme } = useTheme()
onMounted(initTheme)

// Logout asks first, so a stray click never signs staff out mid-task.
// The modal only closes once the request succeeds: a failed logout
// keeps the modal open with the error shown, instead of closing first
// and failing silently (unhandled rejection, still logged in).
const showLogoutModal = ref(false)
const loggingOut = ref(false)
const logoutError = ref('')
const { cardRef: logoutCardRef } = useModalA11y({
  isOpen: () => showLogoutModal.value,
  close: () => { showLogoutModal.value = false },
  canClose: () => !loggingOut.value
})
function openLogout() {
  logoutError.value = ''
  showLogoutModal.value = true
}
async function confirmLogout() {
  if (loggingOut.value) return
  loggingOut.value = true
  logoutError.value = ''
  try {
    await $fetch('/api/admin/logout', { method: 'POST' })
    isAdmin.value = false
    showLogoutModal.value = false
    await navigateTo('/')
  } catch (e: any) {
    logoutError.value = e?.data?.statusMessage || '登出失敗，請再試一次'
  } finally {
    loggingOut.value = false
  }
}

const links = [
  { to: '/admin', label: '總覽', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /></svg>' },
  { to: '/admin/events', label: '活動管理', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 21h20L12 3z" /><path d="M12 12v9" /></svg>' },
  { to: '/admin/checkin', label: '簽到', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg>' },
  { to: '/door', label: '門口簽到', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="1" /><circle cx="14.5" cy="12" r="0.5" /></svg>' },
  { to: '/admin/live', label: '即時簽到', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="2" /><path d="M7.5 7.5a6 6 0 0 0 0 9" /><path d="M16.5 7.5a6 6 0 0 1 0 9" /><path d="M4.5 4.5a10 10 0 0 0 0 15" /><path d="M19.5 4.5a10 10 0 0 1 0 15" /></svg>' },
  { to: '/admin/stats', label: '參加者統計', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="20" x2="12" y2="10" /><line x1="18" y1="20" x2="18" y2="4" /><line x1="6" y1="20" x2="6" y2="16" /></svg>' },
  { to: '/admin/registrations', label: '報名名單', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><rect x="8" y="2" width="8" height="4" rx="1" /></svg>' },
  { to: '/admin/audit', label: '操作記錄', icon: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" /></svg>' }
]
function active(to: string) {
  return to === '/admin' ? route.path === '/admin' : route.path.startsWith(to)
}
</script>

<template>
  <div class="admin-shell">
    <aside class="admin-sidebar">
      <NuxtLink to="/" class="logo side-logo"><span class="logo-mark"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg></span>活動報名</NuxtLink>
      <nav class="side-nav">
        <NuxtLink v-for="l in links" :key="l.to" :to="l.to" :class="{ active: active(l.to) }">
          <span class="side-icon" v-html="l.icon" />{{ l.label }}
        </NuxtLink>
      </nav>
      <div class="side-foot">
        <a href="#" @click.prevent="cycleTheme"><span v-if="themeMode === 'dark'"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" style="vertical-align:-2px"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg> 淺色模式</span><span v-else-if="themeMode === 'light'"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:-2px"><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" /></svg> 跟隨系統</span><span v-else><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" /></svg> 深色模式</span></a>
        <NuxtLink to="/">← 返回前台</NuxtLink>
        <a href="#" @click.prevent="openLogout">登出</a>
      </div>
    </aside>
    <div class="admin-content">
      <slot />
    </div>
    <Teleport to="body">
      <Transition name="modal-scale">
        <div v-if="showLogoutModal" class="modal-overlay modal-transition" @click.self="!loggingOut && (showLogoutModal = false)">
          <div ref="logoutCardRef" class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="admin-logout-modal-title">
            <h2 id="admin-logout-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">登出？</h2>
            <p class="meta" style="margin:.2rem 0 1.2rem">確定要登出管理後台？登出之後要再輸入管理員 Token 先可以入返嚟。</p>
            <p v-if="logoutError" class="alert err" role="alert">{{ logoutError }}</p>
            <div style="display:flex;justify-content:flex-end;gap:.6rem">
              <button class="btn secondary" data-modal-cancel :disabled="loggingOut" @click="showLogoutModal = false">取消</button>
              <button class="btn" :class="{ 'is-busy': loggingOut }" :disabled="loggingOut" @click="confirmLogout">{{ loggingOut ? '登出緊…' : '登出' }}</button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>
