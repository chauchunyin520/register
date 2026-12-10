<script setup lang="ts">
const { isAdmin, refreshAdmin } = useAdminState()
const route = useRoute()
const token = ref('')
const { error, flashError } = useToast()
const busy = ref(false)

// Where to go after login: the page the staff member came from (e.g.
// the door kiosk), if it is a safe same-site path; otherwise /admin.
function afterLoginDest() {
  const r = route.query.redirect
  return typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') ? r : '/admin'
}

// Already logged in? The login page should go straight to the backend,
// not ask for the token again (that made the session look "lost").
onMounted(async () => {
  if (await refreshAdmin()) await navigateTo(afterLoginDest())
})

async function login() {
  busy.value = true
  try {
    await $fetch('/api/admin/login', { method: 'POST', body: { token: token.value } })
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
    <section class="panel">
      <h1>工作人員登入</h1>
      <p class="meta">登入之後可以管理活動海報、做簽到同睇報名名單。登入狀態維持 8 小時。</p>
      <form @submit.prevent="login">
        <label class="field">
          管理員 Token
          <input v-model="token" type="password" autocomplete="current-password" placeholder="輸入管理員 Token" />
        </label>
        <button type="submit" class="btn block" :disabled="busy || !token"><span v-if="busy" class="spinner"></span>{{ busy ? '登入緊…' : '登入' }}</button>
        <Transition name="toast"><p v-if="error" class="alert err">{{ error }}</p></Transition>
      </form>
    </section>
  </main>
</template>
