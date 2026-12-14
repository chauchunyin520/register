<script setup lang="ts">
const { isAdmin, refreshAdmin } = useAdminState()
const route = useRoute()
const { mode: themeMode, init: initTheme, cycle: cycleTheme } = useTheme()
// Shared by the toggle's title and aria-label, so both stay in sync.
const themeLabel = computed(() => `主題：${themeMode.value === 'auto' ? '跟隨系統' : themeMode.value === 'dark' ? '深色' : '淺色'}`)

onMounted(() => { refreshAdmin(); initTheme() })
watch(() => route.path, refreshAdmin)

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
</script>

<template>
  <header class="site-header">
    <div class="inner">
      <NuxtLink to="/" class="logo"><span class="logo-mark"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg></span>活動報名</NuxtLink>
      <nav>
        <NuxtLink to="/">活動列表</NuxtLink>
        <template v-if="isAdmin !== null">
          <template v-if="isAdmin">
            <NuxtLink to="/admin">管理後台</NuxtLink>
            <a href="#" @click.prevent="openLogout">登出</a>
          </template>
          <NuxtLink v-else to="/login">工作人員登入</NuxtLink>
        </template>
        <a href="#" @click.prevent="cycleTheme" :title="themeLabel" :aria-label="themeLabel" style="display:inline-flex;align-items:center">
          <svg v-if="themeMode === 'dark'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
          <svg v-else-if="themeMode === 'light'" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z" /></svg>
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" /></svg>
        </a>
      </nav>
    </div>
  </header>
  <slot />
  <footer class="site-footer">
    <div class="inner">免費活動報名系統</div>
  </footer>
  <Teleport to="body">
    <Transition name="modal-scale">
      <div v-if="showLogoutModal" class="modal-overlay modal-transition" @click.self="!loggingOut && (showLogoutModal = false)">
        <div ref="logoutCardRef" class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="logout-modal-title">
          <h2 id="logout-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">登出？</h2>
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
</template>
