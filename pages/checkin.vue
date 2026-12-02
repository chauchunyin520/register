<script setup lang="ts">
// Staff check-in page. For camera scanning, add a QR scanner library
// (e.g. html5-qrcode) and pass the decoded text into `token` — the API call is identical.
const adminToken = ref('')
const token = ref('')
const message = ref('')
const kind = ref<'ok' | 'warn' | 'err' | ''>('')
const busy = ref(false)

async function checkin() {
  message.value = ''
  kind.value = ''
  busy.value = true
  try {
    const r: any = await $fetch('/api/checkin', {
      method: 'POST',
      headers: { 'x-admin-token': adminToken.value },
      body: { token: token.value.trim() }
    })
    if (r.alreadyCheckedIn) {
      kind.value = 'warn'
      message.value = `⚠️ ${r.email} 之前已經簽到過`
    } else {
      kind.value = 'ok'
      message.value = `✅ 簽到成功：${r.email}`
      token.value = ''
    }
  } catch (e: any) {
    kind.value = 'err'
    message.value = `❌ ${e?.data?.statusMessage || '簽到失敗'}`
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="container">
    <section class="panel">
      <h1>工作人員簽到</h1>
      <p class="meta">輸入管理員 Token，再貼上參加者 QR code 嘅內容即可簽到。</p>

      <label class="field">
        管理員 Token
        <input v-model="adminToken" type="password" autocomplete="off" placeholder="NUXT_ADMIN_TOKEN" />
      </label>
      <label class="field">
        QR code 內容（掃描或貼上）
        <input v-model="token" type="text" placeholder="registrationId.signature" @keyup.enter="checkin" />
      </label>
      <button class="btn block" :disabled="busy || !token" @click="checkin">
        {{ busy ? '處理緊…' : '簽到' }}
      </button>
      <p v-if="message" class="alert" :class="kind">{{ message }}</p>
    </section>
  </main>
</template>
