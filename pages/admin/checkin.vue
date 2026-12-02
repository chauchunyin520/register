<script setup lang="ts">
definePageMeta({ middleware: 'admin' })

// Staff check-in: scan with the phone camera or paste the QR content.
// Login session cookie authenticates the API call — no token field here.
const token = ref('')
const message = ref('')
const kind = ref<'ok' | 'warn' | 'err' | ''>('')
const busy = ref(false)
const scanning = ref(false)
let scanner: any = null

async function stopScan() {
  if (scanner) {
    try { await scanner.stop() } catch { /* already stopped */ }
    try { scanner.clear() } catch { /* noop */ }
    scanner = null
  }
  scanning.value = false
}

async function startScan() {
  message.value = ''
  kind.value = ''
  try {
    const { Html5Qrcode } = await import('html5-qrcode')
    scanner = new Html5Qrcode('qr-reader')
    scanning.value = true
    await scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 250, height: 250 } },
      async (decodedText: string) => {
        token.value = decodedText
        await stopScan()
        await checkin()
      },
      () => { /* per-frame decode failures are normal while aiming */ }
    )
  } catch {
    scanning.value = false
    kind.value = 'err'
    message.value = '❌ 開唔到鏡頭，請檢查瀏覽器嘅鏡頭權限，或者改用貼上 QR 內容'
  }
}

onBeforeUnmount(stopScan)

async function checkin() {
  message.value = ''
  kind.value = ''
  busy.value = true
  try {
    const r: any = await $fetch('/api/checkin', {
      method: 'POST',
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
    <NuxtLink to="/admin" class="back-link">← 返回管理後台</NuxtLink>
    <section class="panel">
      <h1>工作人員簽到</h1>
      <p class="meta">用手機鏡頭掃描參加者嘅 QR code，或者貼上 QR 內容即可簽到。</p>

      <div v-show="scanning" id="qr-reader" style="width:100%; border-radius:12px; overflow:hidden; margin-bottom:1rem;" />
      <button v-if="!scanning" class="btn block" style="margin-bottom:.75rem" @click="startScan">📷 開鏡頭掃描 QR code</button>
      <button v-else class="btn secondary block" style="margin-bottom:.75rem" @click="stopScan">停止掃描</button>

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
