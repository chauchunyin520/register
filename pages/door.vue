<script setup lang="ts">
// 門口精簡版簽到頁：獨立全版、無 sidebar，大鏡頭、大字結果，專俾門口部機用。
// 登入一次（admin session cookie）之後就一路用得；掃描成功會自動喺 2.5 秒後
// 重開鏡頭，等下一位參加者即刻掃。簽到邏輯同 /admin/checkin 共用同一個 API。
definePageMeta({ middleware: 'admin', layout: false })
import { fmtDateTime, fmtDateTimeShort } from '../shared/dates'

useHead({ title: '門口簽到' })

const token = ref('')
const message = ref('')
const kind = ref<'ok' | 'warn' | 'err' | ''>('')
const busy = ref(false)
const lastResult = ref<any>(null)
const scanning = ref(false)
// 呢部機今節計數（只計呢個分頁，重新載入會歸零）。
const sessionOk = ref(0)
const sessionRepeat = ref(0)
let scanner: any = null
let resumeTimer: any = null

async function stopScan() {
  if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null }
  if (scanner) {
    try { await scanner.stop() } catch { /* already stopped */ }
    try { scanner.clear() } catch { /* noop */ }
    scanner = null
  }
  scanning.value = false
}

async function startScan(clearMsg = true) {
  if (clearMsg) { message.value = ''; kind.value = '' }
  try {
    const { Html5Qrcode } = await import('html5-qrcode')
    scanner = new Html5Qrcode('qr-reader')
    scanning.value = true
    await scanner.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 280, height: 280 } },
      async (decodedText: string) => {
        token.value = decodedText
        await stopScan()
        await checkin(true)
      },
      () => { /* per-frame decode failures are normal while aiming */ }
    )
  } catch {
    scanning.value = false
    kind.value = 'err'
    message.value = '❌ 開唔到鏡頭，請檢查瀏覽器嘅鏡頭權限，或者改用貼上 QR 內容'
  }
}

async function checkin(fromCamera = false) {
  message.value = ''
  kind.value = ''
  busy.value = true
  try {
    const r: any = await $fetch('/api/checkin', {
      method: 'POST',
      body: { token: token.value.trim() }
    })
    lastResult.value = r
    if (r.alreadyCheckedIn) {
      kind.value = 'warn'
      message.value = `⚠️ 之前已經簽到過`
      sessionRepeat.value++
    } else {
      kind.value = 'ok'
      message.value = `✅ 簽到成功`
      sessionOk.value++
      token.value = ''
    }
  } catch (e: any) {
    lastResult.value = null
    kind.value = 'err'
    message.value = `❌ ${e?.data?.statusMessage || '簽到失敗'}`
  } finally {
    busy.value = false
    // 鏡頭掃描成功／重複掃描：2.5 秒後自動重開鏡頭，等下一位即刻掃。
    // 出錯就唔自動重開，等工作人員睇清楚再人手開過。
    if (fromCamera && kind.value !== 'err') {
      resumeTimer = setTimeout(() => { startScan(false) }, 2500)
    }
  }
}

onBeforeUnmount(() => {
  if (resumeTimer) clearTimeout(resumeTimer)
  stopScan()
})
</script>

<template>
  <main class="door">
    <div class="door-inner">
      <div class="door-top">
        <h1>門口簽到</h1>
        <NuxtLink to="/admin" class="door-back">← 返回管理後台</NuxtLink>
      </div>
      <p class="door-count">呢部機今節已簽到 <strong>{{ sessionOk }}</strong> 人<span v-if="sessionRepeat"> · 重複掃描 {{ sessionRepeat }} 次</span></p>

      <div v-show="scanning" id="qr-reader" class="door-reader" />
      <button v-if="!scanning" class="btn block door-big-btn" @click="startScan()">📷 開鏡頭掃描 QR code</button>
      <button v-else class="btn secondary block door-big-btn" @click="stopScan">停止掃描</button>

      <label class="field door-field">
        QR code 內容（掃描或貼上）
        <input v-model="token" type="text" placeholder="registrationId.signature" @keyup.enter="checkin(false)" />
      </label>
      <button class="btn block door-big-btn" :disabled="busy || !token" @click="checkin(false)">
        {{ busy ? '處理緊…' : '簽到' }}
      </button>

      <Transition name="toast"><p v-if="message" class="alert door-result" :class="kind">{{ message }}</p></Transition>

      <div v-if="lastResult" class="door-card">
        <h2>🎪 {{ lastResult.event?.title || '活動' }}</h2>
        <p class="door-name">{{ lastResult.staff_name || lastResult.email }}</p>
        <p class="meta">🕐 {{ fmtDateTime(lastResult.event?.starts_at) }}<span v-if="lastResult.event?.location"> · 📍 {{ lastResult.event.location }}</span></p>
        <hr />
        <table>
          <tbody>
            <tr><td>電郵</td><td>{{ lastResult.email }}</td></tr>
            <tr><td>組別</td><td>{{ lastResult.group_name || '—' }}</td></tr>
            <tr><td>單位代碼</td><td>{{ lastResult.unit_code || '—' }}</td></tr>
            <tr><td>職系</td><td>{{ lastResult.grade || '—' }}</td></tr>
            <tr><td>簽到時間</td><td>{{ fmtDateTimeShort(lastResult.checked_in_at) }}</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </main>
</template>

<style>
.door {
  min-height: 100vh;
  padding: 1.5rem 1rem 3rem;
  display: flex;
  justify-content: center;
}
.door-inner { width: 100%; max-width: 640px; }
.door-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 1rem;
  flex-wrap: wrap;
}
.door-top h1 { font-size: 2rem; margin: 0; }
.door-back { font-size: .95rem; color: var(--muted); }
.door-count { margin: .5rem 0 1.25rem; color: var(--muted); font-size: 1.05rem; }
.door-count strong { color: var(--text); font-size: 1.4rem; }
.door-reader { width: 100%; border-radius: 16px; overflow: hidden; margin-bottom: 1rem; }
.door-big-btn { font-size: 1.25rem; padding: .9rem 1rem; margin-bottom: .75rem; }
.door-field { font-size: 1.1rem; }
.door-field input { font-size: 1.15rem; padding: .8rem; }
.door-result { font-size: 1.6rem; font-weight: 700; text-align: center; padding: 1rem; }
.door-card {
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 1.25rem 1.5rem;
  margin-top: 1.25rem;
  text-align: left;
}
.door-card h2 { margin: .1rem 0 .25rem; font-size: 1.25rem; }
.door-name { font-size: 1.9rem; font-weight: 800; margin: .25rem 0 .5rem; line-height: 1.2; }
.door-card hr { border: none; border-top: 1px dashed var(--border); margin: .8rem 0; }
.door-card table { border-collapse: collapse; font-size: 1.05rem; }
.door-card td { padding: .25rem .9rem .25rem 0; }
.door-card td:first-child { color: var(--muted); }
@media (max-width: 560px) {
  .door-top h1 { font-size: 1.7rem; }
  .door-name { font-size: 1.6rem; }
  .door-result { font-size: 1.35rem; }
}
</style>
