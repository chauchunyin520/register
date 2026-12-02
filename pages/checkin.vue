<script setup lang="ts">
// Check-in moved behind staff login — keep old links working.
await navigateTo('/admin/checkin', { replace: true })
</script>

<template>
  <main class="container">
    <p class="meta">簽到功能已搬去工作人員專區，正在轉頁…</p>
  </main>
</template>
