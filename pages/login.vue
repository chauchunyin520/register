<script setup lang="ts">
// Already logged in? middleware/guest.ts redirects before the form
// renders, so the login page never flashes for logged-in staff.
definePageMeta({ middleware: 'guest' })
const { isAdmin } = useAdminState()
const route = useRoute()
const token = ref('')
const showToken = ref(false)
const { error, flashError } = useToast()
const busy = ref(false)

// Where to go after login: the page the staff member came from (e.g.
// the door kiosk), if it is a safe same-site path; otherwise /admin.
function afterLoginDest() {
  const r = route.query.redirect
  return typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') ? r : '/admin'
}

async function login() {
  busy.value = true
  try {
    // Trim: a token pasted with surrounding spaces must not fail login.
    await $fetch('/api/admin/login', { method: 'POST', body: { token: token.value.trim() } })
    isAdmin.value = true
    await navigateTo(afterLoginDest())
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '登入失敗，請再試一次')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="container">
    <section class="panel login-panel">
      <div class="login-brand"><span class="logo-mark"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg></span>活動報名</div>
      <h1>工作人員登入</h1>
      <p class="meta">登入之後可以管理活動海報、做簽到同睇報名名單。登入狀態維持 8 小時。</p>
      <form @submit.prevent="login">
        <label class="field">
          管理員 Token
          <span style="display:flex;gap:.5rem;align-items:center;margin-top:.4rem">
            <input v-model="token" :type="showToken ? 'text' : 'password'" autocomplete="current-password" placeholder="輸入管理員 Token" style="flex:1;min-width:0;margin-top:0" />
            <button type="button" class="btn secondary sm" @click="showToken = !showToken">{{ showToken ? '隱藏' : '顯示' }}</button>
          </span>
        </label>
        <button type="submit" class="btn block" :disabled="busy || !token.trim()"><span v-if="busy" class="spinner"></span>{{ busy ? '登入緊…' : '登入' }}</button>
        <div aria-live="polite"><Transition name="toast"><p v-if="error" class="alert err" role="alert">{{ error }}</p></Transition></div>
      </form>
    </section>
  </main>
</template>
