<script setup lang="ts">
const { isAdmin, refreshAdmin } = useAdminState()
const route = useRoute()

onMounted(refreshAdmin)
watch(() => route.path, refreshAdmin)

async function logout() {
  await $fetch('/api/admin/logout', { method: 'POST' })
  isAdmin.value = false
  await navigateTo('/')
}
</script>

<template>
  <header class="site-header">
    <div class="inner">
      <NuxtLink to="/" class="logo"><span class="dot" />活動報名</NuxtLink>
      <nav>
        <NuxtLink to="/">活動列表</NuxtLink>
        <template v-if="isAdmin">
          <NuxtLink to="/admin">管理後台</NuxtLink>
          <a href="#" @click.prevent="logout">登出</a>
        </template>
        <NuxtLink v-else to="/login">工作人員登入</NuxtLink>
      </nav>
    </div>
  </header>
  <NuxtPage />
  <footer class="site-footer">
    <div class="inner">免費活動報名系統 · Nuxt + Cloudflare Pages / D1 / KV</div>
  </footer>
</template>
