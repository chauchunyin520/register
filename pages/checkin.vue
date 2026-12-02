<script setup lang="ts">
// Staff check-in page. For camera scanning, add a QR scanner library
// (e.g. html5-qrcode) and pass the decoded text into `token` — the API call is identical.
const adminToken = ref('')
const token = ref('')
const message = ref('')

async function checkin() {
  message.value = ''
  try {
    const r: any = await $fetch('/api/checkin', {
      method: 'POST',
      headers: { 'x-admin-token': adminToken.value },
      body: { token: token.value.trim() }
    })
    message.value = r.alreadyCheckedIn
      ? `⚠️ ${r.email} 之前已經簽到過`
      : `✅ 簽到成功：${r.email}`
  } catch (e: any) {
    message.value = `❌ ${e?.data?.statusMessage || '簽到失敗'}`
  }
}
</script>

<template>
  <main style="max-width:560px;margin:2rem auto;padding:0 1rem;font-family:system-ui">
    <h1>工作人員簽到</h1>
    <label>管理員 Token
      <input v-model="adminToken" type="password" style="display:block;width:100%;padding:.5rem;margin:.5rem 0" />
    </label>
    <label>QR code 內容（掃描或貼上）
      <input v-model="token" style="display:block;width:100%;padding:.5rem;margin:.5rem 0" placeholder="registrationId.signature" />
    </label>
    <button @click="checkin" style="padding:.5rem 1.5rem">簽到</button>
    <p v-if="message">{{ message }}</p>
  </main>
</template>
