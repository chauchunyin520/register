<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })
import { fmtDateTime, fmtDateTimeShort } from '../../shared/dates'

// Staff check-in: scan with the phone camera or paste the QR content.
// Login session cookie authenticates the API call — no token field here.
const token = ref('')
const message = ref('')
const kind = ref<'ok' | 'warn' | 'err' | ''>('')
const busy = ref(false)
const lastResult = ref<any>(null)
let msgTimer: any = null
watch(message, (v) => {
  clearTimeout(msgTimer)
  if (v) msgTimer = setTimeout(() => { message.value = ''; kind.value = '' }, 4500)
})
const scanning = ref(false)
let scanner: any = null
// Auto-resume timer, same as the door kiosk: after a camera scan that
// succeeds (or repeats), the camera reopens after 2.5s for the next
// person. Errors never auto-resume.
let resumeTimer: any = null
// Re-entrancy guards, same as the door kiosk: startScan is async
// (dynamic import + camera start), so a double tap or an unmount
// mid-start must not leave two scanners or an orphan camera.
let starting = false
let scanHandled = false
let unmounted = false

async function stopScan() {
  if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null }
  const s = scanner
  scanner = null
  if (s) {
    try { await s.stop() } catch { /* already stopped */ }
    try { s.clear() } catch { /* noop */ }
  }
  scanning.value = false
}

async function startScan(clearMsg = true) {
  if (scanning.value || starting || unmounted) return
  // A manual start supersedes any pending auto-resume.
  if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null }
  starting = true
  if (clearMsg) { message.value = ''; kind.value = '' }
  try {
    const { Html5Qrcode } = await import('html5-qrcode')
    if (unmounted) return
    const s = new Html5Qrcode('qr-reader')
    scanner = s
    scanHandled = false
    scanning.value = true
    await s.start(
      { facingMode: 'environment' },
      { fps: 10, qrbox: { width: 250, height: 250 } },
      async (decodedText: string) => {
        // One decode per camera session, and never while a check-in
        // is already in flight.
        if (scanHandled || busy.value) return
        scanHandled = true
        token.value = decodedText
        await stopScan()
        await checkin(true)
      },
      () => { /* per-frame decode failures are normal while aiming */ }
    )
    // Stopped (or unmounted) while the camera was starting: shut the
    // scanner that just came up down instead of orphaning it.
    if (scanner !== s || unmounted) {
      try { await s.stop() } catch { /* already stopped */ }
      try { s.clear() } catch { /* noop */ }
      if (scanner === s) scanner = null
      scanning.value = false
    }
  } catch {
    if (scanner) { try { scanner.clear() } catch { /* noop */ } scanner = null }
    scanning.value = false
    if (!unmounted) {
      kind.value = 'err'
      message.value = '❌ 開唔到鏡頭，請檢查瀏覽器嘅鏡頭權限，或者改用貼上 QR 內容'
    }
  } finally {
    starting = false
  }
}

onBeforeUnmount(() => {
  unmounted = true
  clearTimeout(msgTimer)
  if (resumeTimer) clearTimeout(resumeTimer)
  stopScan()
})

async function checkin(fromCamera = false) {
  // One check-in at a time: scan callback, Enter key and the button
  // can all fire while a request is in flight.
  if (busy.value) return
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
      message.value = `⚠️ ${r.staff_name || r.email} 之前已經簽到過`
      token.value = ''
    } else {
      kind.value = 'ok'
      message.value = `✅ 簽到成功：${r.staff_name || r.email}`
      token.value = ''
    }
  } catch (e: any) {
    lastResult.value = null
    kind.value = 'err'
    message.value = `❌ ${e?.data?.statusMessage || '簽到失敗'}`
    // Session expired: go to login and come back here, same as the
    // door kiosk. Keep the token in the input — clearing it before
    // the redirect just forces staff to scan/paste it again.
    const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
    if (status === 401) {
      await navigateTo('/login?redirect=/admin/checkin')
    } else {
      token.value = ''
    }
  } finally {
    busy.value = false
    // Camera scan succeeded or repeated: reopen the camera after 2.5s
    // for the next person, same as the door kiosk. Errors never
    // auto-resume — staff should read the message first. Manual
    // (pasted/typed) check-ins never resume either.
    if (fromCamera && kind.value !== 'err' && !unmounted) {
      resumeTimer = setTimeout(() => { startScan(false) }, 2500)
    }
  }
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/admin" class="btn secondary sm" style="margin-bottom:1rem">← 返回管理後台</NuxtLink>
    <section class="panel">
      <h1>工作人員簽到</h1>
      <p class="meta">用手機鏡頭掃描參加者嘅 QR code，或者貼上 QR 內容即可簽到。門口專用精簡版：<NuxtLink to="/door">去門口簽到 →</NuxtLink></p>

      <div v-show="scanning" id="qr-reader" style="width:100%; border-radius:12px; overflow:hidden; margin-bottom:1rem;" />
      <button v-if="!scanning" class="btn block" style="margin-bottom:.75rem" @click="startScan"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg> 開鏡頭掃描 QR code</button>
      <button v-else class="btn secondary block" style="margin-bottom:.75rem" @click="stopScan">停止掃描</button>

      <label class="field">
        QR code 內容（掃描或貼上）
        <input v-model="token" type="text" placeholder="registrationId.signature" @keyup.enter="checkin" />
      </label>
      <button class="btn block" :class="{ 'is-busy': busy }" :disabled="busy || !token" @click="checkin">
        {{ busy ? '處理緊…' : '簽到' }}
      </button>
      <div aria-live="polite"><Transition name="toast"><p v-if="message" class="alert" :class="kind" :role="kind === 'err' ? 'alert' : undefined">{{ message }}</p></Transition></div>

      <div v-if="lastResult" style="border:1px solid var(--border);border-radius:12px;padding:1rem 1.25rem;margin-top:1rem;text-align:left">
        <h2 style="margin:.1rem 0 .6rem;font-size:1.1rem"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M12 3 2 21h20L12 3z" /><path d="M12 12v9" /></svg> {{ lastResult.event?.title || '活動' }}</h2>
        <p class="meta" style="margin:.15rem 0"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(lastResult.event?.starts_at) }}<span v-if="lastResult.event?.location"> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ lastResult.event.location }}</span></p>
        <hr style="border:none;border-top:1px dashed var(--border);margin:.7rem 0" />
        <table style="border-collapse:collapse;font-size:.95rem">
          <tbody>
            <tr><td style="padding:.2rem .8rem .2rem 0;color:var(--muted)">姓名</td><td><strong>{{ lastResult.staff_name || '—' }}</strong></td></tr>
            <tr><td style="padding:.2rem .8rem .2rem 0;color:var(--muted)">電郵</td><td>{{ lastResult.email }}</td></tr>
            <tr><td style="padding:.2rem .8rem .2rem 0;color:var(--muted)">組別</td><td>{{ lastResult.group_name || '—' }}</td></tr>
            <tr><td style="padding:.2rem .8rem .2rem 0;color:var(--muted)">單位代碼</td><td>{{ lastResult.unit_code || '—' }}</td></tr>
            <tr><td style="padding:.2rem .8rem .2rem 0;color:var(--muted)">職系</td><td>{{ lastResult.grade || '—' }}</td></tr>
            <tr><td style="padding:.2rem .8rem .2rem 0;color:var(--muted)">簽到時間</td><td>{{ fmtDateTimeShort(lastResult.checked_in_at) }}</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>
</template>
