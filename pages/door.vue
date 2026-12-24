<script setup lang="ts">
// 門口精簡版簽到頁：獨立全版、無 sidebar，專俾門口部機用。
// 登入一次（admin session cookie）之後就一路用得。
// - 開頁自動開鏡頭；掃完 2.5 秒自動重開，等下一位即刻掃
// - 提示音：成功兩聲、重複一聲、失敗低鳴（WebAudio，唔使音檔）
// - 今日活動即時人數（每 10 秒更新）＋最近簽到名單
// - Wake Lock 防瞌睡、全螢幕按鈕
// 簽到邏輯同 /admin/checkin 共用同一個 API。
definePageMeta({ middleware: 'admin', layout: false })
import { fmtDateTime, fmtDateTimeShort } from '../shared/dates'

useHead({ title: '門口簽到' })

const token = ref('')
const message = ref('')
const kind = ref<'ok' | 'warn' | 'err' | ''>('')
const busy = ref(false)
const lastResult = ref<any>(null)
const scanning = ref(false)
// 登入過期（session 8 小時）：401 就自動去登入頁，帶 redirect 登入後返嚟呢頁。
function kickToLogin(e: any) {
  const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
  if (status === 401) navigateTo('/login?redirect=/door')
}
// 登出要問一聲先，唔好一撳就出（同後台側欄一樣）。請求成功先閂
// modal：失敗就留喺 modal 顯示錯誤，唔好先閂先發請求靜默失敗。
const { isAdmin } = useAdminState()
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
// 呢部機今節計數（只計呢個分頁，重新載入會歸零）。
const sessionOk = ref(0)
const sessionRepeat = ref(0)
let scanner: any = null
let resumeTimer: any = null
// Re-entrancy guards: startScan is async (dynamic import + camera
// start), so without these a double tap, a stale resume timer, or an
// unmount mid-start can leave two scanners or an orphan camera.
let starting = false
let scanHandled = false
let unmounted = false

// ---- 提示音（WebAudio） ----
const soundOn = ref(true)
let audioCtx: any = null
function beep(freq: number, dur = 0.15, delay = 0) {
  if (!soundOn.value) return
  try {
    audioCtx = audioCtx || new (window.AudioContext || (window as any).webkitAudioContext)()
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {})
    const t = audioCtx.currentTime + delay
    const o = audioCtx.createOscillator()
    const g = audioCtx.createGain()
    o.type = 'sine'
    o.frequency.value = freq
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.02)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(g)
    g.connect(audioCtx.destination)
    o.start(t)
    o.stop(t + dur + 0.05)
  } catch { /* 播唔到聲都唔影響簽到 */ }
}
const soundOk = () => { beep(880, 0.12); beep(1318.5, 0.18, 0.12) }
const soundWarn = () => { beep(660, 0.2) }
const soundErr = () => { beep(196, 0.3) }

// ---- 今日活動即時人數 ----
const todayEvents = ref<any[]>([])
const countsLoaded = ref(false)
// First load failed (and nothing to show yet): say so instead of
// pretending there are no events today. Later poll failures keep the
// last good numbers, so this only matters while todayEvents is empty.
const countsFailed = ref(false)
const counts = ref<Record<string, { checkedIn: number; expected: number; waitlisted: number; recent: any[] }>>({})
const countsUpdated = ref('')
let countsTimer: any = null

// HKT 日期 YYYY-MM-DD
function hkDateStr(ms: number) {
  return new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Hong_Kong' })
}

// Request sequencing, same guard as the live board: the 10s poll and
// the post-check-in refresh overlap, and a slow reply must never
// overwrite newer counts. Only the latest load may write state.
let countsSeq = 0

async function loadCounts() {
  const seq = ++countsSeq
  try {
    const events: any[] = await $fetch('/api/admin/events')
    if (seq !== countsSeq) return
    const today = hkDateStr(Date.now())
    const todays = (events || []).filter((e: any) => {
      const t = new Date(e.starts_at).getTime()
      return !isNaN(t) && hkDateStr(t) === today && !e.archived && !e.draft && e.status !== 'cancelled'
    })
    todayEvents.value = todays
    countsFailed.value = false
    for (const ev of todays) {
      if (seq !== countsSeq) return
      try {
        const rows: any[] = await $fetch('/api/admin/registrations', { query: { eventId: ev.id } })
        if (seq !== countsSeq) return
        const ci = rows.filter((r: any) => r.status === 'checked_in')
        const cf = rows.filter((r: any) => r.status === 'confirmed')
        const wl = rows.filter((r: any) => r.status === 'waitlisted')
        const recent = [...ci]
          .sort((a: any, b: any) => String(b.checked_in_at || '').localeCompare(String(a.checked_in_at || '')))
          .slice(0, 5)
        counts.value = { ...counts.value, [ev.id]: { checkedIn: ci.length, expected: ci.length + cf.length, waitlisted: wl.length, recent } }
      } catch (e: any) { kickToLogin(e) /* 保留上次數字 */ }
    }
    if (seq !== countsSeq) return
    countsUpdated.value = new Date().toLocaleTimeString('zh-HK', { timeZone: 'Asia/Hong_Kong', hour12: false })
  } catch (e: any) { if (seq === countsSeq) { kickToLogin(e); countsFailed.value = true /* 保留上次數字 */ } }
  finally { if (seq === countsSeq) countsLoaded.value = true }
}

// ---- 防瞌睡（Wake Lock） ----
let wakeSentinel: any = null
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeSentinel = await (navigator as any).wakeLock.request('screen')
      wakeSentinel.addEventListener('release', () => { wakeSentinel = null })
    }
  } catch { /* 唔支援或被拒都唔影響簽到 */ }
}
function onVisibility() {
  if (!document.hidden && !wakeSentinel) requestWakeLock()
}

// ---- 全螢幕 ----
const isFullscreen = ref(false)
const canFullscreen = ref(false)
function onFsChange() { isFullscreen.value = !!document.fullscreenElement }
function toggleFullscreen() {
  try {
    if (document.fullscreenElement) document.exitFullscreen()
    else document.documentElement.requestFullscreen()
  } catch { /* 唔支援就算 */ }
}

// ---- 掃描 ----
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
      { fps: 10, qrbox: { width: 280, height: 280 } },
      async (decodedText: string) => {
        // One decode per camera session, and never while a check-in
        // is already in flight — the camera keeps running and will
        // decode again once the current one finishes.
        if (scanHandled || busy.value) return
        scanHandled = true
        token.value = decodedText
        await stopScan()
        await checkin(true)
      },
      () => { /* per-frame decode failures are normal while aiming */ }
    )
    // Stopped (or unmounted) while the camera was starting: the
    // scanner that just came up is no longer the current one — shut
    // it down instead of leaving an orphan camera running.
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
      message.value = '❌ 開唔到鏡頭，請檢查瀏覽器嘅鏡頭權限，或者撳下面個掣再試'
    }
  } finally {
    starting = false
  }
}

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
      message.value = `⚠️ 之前已經簽到過`
      sessionRepeat.value++
      soundWarn()
      token.value = ''
    } else {
      kind.value = 'ok'
      message.value = `✅ 簽到成功`
      sessionOk.value++
      soundOk()
      token.value = ''
    }
    loadCounts()
  } catch (e: any) {
    lastResult.value = null
    kind.value = 'err'
    message.value = `❌ ${e?.data?.statusMessage || '簽到失敗'}`
    token.value = ''
    soundErr()
    kickToLogin(e)
  } finally {
    busy.value = false
    // 鏡頭掃描成功／重複掃描：2.5 秒後自動重開鏡頭，等下一位即刻掃。
    // 出錯就唔自動重開，等工作人員睇清楚再人手開過。
    if (fromCamera && kind.value !== 'err' && !unmounted) {
      resumeTimer = setTimeout(() => { startScan(false) }, 2500)
    }
  }
}

onMounted(() => {
  loadCounts()
  countsTimer = setInterval(() => { if (!document.hidden) loadCounts() }, 10000)
  requestWakeLock()
  document.addEventListener('visibilitychange', onVisibility)
  document.addEventListener('fullscreenchange', onFsChange)
  canFullscreen.value = !!document.fullscreenEnabled
  // 提示音要人手互動先播得（瀏覽器限制）：第一次撳任何地方就喚醒 AudioContext。
  const unlock = () => {
    try {
      audioCtx = audioCtx || new (window.AudioContext || (window as any).webkitAudioContext)()
      audioCtx.resume().catch(() => {})
    } catch { /* ignore */ }
  }
  document.addEventListener('pointerdown', unlock, { once: true })
  // 開頁自動開鏡頭；唔得（未授權／瀏覽器要人手撳）會顯示錯誤，大按鈕仍然喺度。
  startScan(false)
})

onBeforeUnmount(() => {
  unmounted = true
  if (resumeTimer) clearTimeout(resumeTimer)
  if (countsTimer) clearInterval(countsTimer)
  document.removeEventListener('visibilitychange', onVisibility)
  document.removeEventListener('fullscreenchange', onFsChange)
  if (wakeSentinel) { try { wakeSentinel.release() } catch { /* ignore */ } }
  stopScan()
})
</script>

<template>
  <main class="door">
    <div class="door-inner">
      <div class="door-top">
        <h1>門口簽到</h1>
        <div class="door-tools">
          <button class="door-tool" :aria-pressed="soundOn" @click="soundOn = !soundOn" :title="soundOn ? '撳一下靜音' : '撳一下開返提示音'"><span v-if="soundOn"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /></svg> 提示音</span><span v-else><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><line x1="23" y1="9" x2="17" y2="15" /><line x1="17" y1="9" x2="23" y2="15" /></svg> 已靜音</span></button>
          <button v-if="canFullscreen" class="door-tool" @click="toggleFullscreen"><span v-if="isFullscreen"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" /></svg> 退出全螢幕</span><span v-else><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" /></svg> 全螢幕</span></button>
          <NuxtLink to="/admin" class="door-back">← 返回管理後台</NuxtLink>
          <button type="button" class="door-tool" @click="openLogout">登出</button>
        </div>
      </div>
      <p class="door-count">呢部機今節已簽到 <strong>{{ sessionOk }}</strong> 人<span v-if="sessionRepeat"> · 重複掃描 {{ sessionRepeat }} 次</span></p>

      <section v-if="todayEvents.length" class="door-today">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg> 今日活動 <span v-if="countsUpdated" class="meta">· {{ countsUpdated }} 更新</span></h2>
        <div v-for="ev in todayEvents" :key="ev.id" class="door-event">
          <p class="door-event-title"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M12 3 2 21h20L12 3z" /><path d="M12 12v9" /></svg> {{ ev.title }}</p>
          <p class="meta"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(ev.starts_at) }}<span v-if="ev.location"> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ ev.location }}</span></p>
          <p v-if="counts[ev.id]" class="door-event-count">
            ✅ 已簽到 <strong>{{ counts[ev.id].checkedIn }}</strong> / 應到 <strong>{{ counts[ev.id].expected }}</strong> 人
            <span v-if="counts[ev.id].waitlisted"> · ⏳ 候補 {{ counts[ev.id].waitlisted }} 人</span>
          </p>
          <div v-if="counts[ev.id] && counts[ev.id].expected" class="seats" style="max-width:420px"><div class="bar" style="height:9px"><i :style="{ width: (counts[ev.id].checkedIn / counts[ev.id].expected * 100) + '%' }" /></div></div>
          <div v-if="counts[ev.id] && counts[ev.id].recent.length" class="door-recent">
            <p class="meta" style="margin:.6rem 0 .2rem"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></svg> 最近簽到</p>
            <ul>
              <li v-for="r in counts[ev.id].recent" :key="r.id">
                <strong>{{ r.staff_name || r.email }}</strong>
                <span class="meta"> · {{ fmtDateTimeShort(r.checked_in_at) }}</span>
              </li>
            </ul>
          </div>
        </div>
      </section>
      <p v-else-if="!countsLoaded" class="meta">載入緊…</p>
      <p v-else-if="countsFailed" class="alert err">⚠️ 今日活動載入失敗，唔代表今日無活動。 <button type="button" class="btn secondary sm" @click="loadCounts">再試一次</button></p>
      <p v-else class="meta">今日無活動。</p>

      <div v-show="scanning" id="qr-reader" class="door-reader" />
      <button v-if="!scanning" class="btn block door-big-btn" @click="startScan()"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg> 開鏡頭掃描 QR code</button>
      <button v-else class="btn secondary block door-big-btn" @click="stopScan">停止掃描</button>

      <label class="field door-field">
        QR code 內容（掃描或貼上）
        <input v-model="token" type="text" placeholder="registrationId.signature" @keyup.enter="checkin(false)" />
      </label>
      <button class="btn block door-big-btn" :class="{ 'is-busy': busy }" :disabled="busy || !token" @click="checkin(false)">
        {{ busy ? '處理緊…' : '簽到' }}
      </button>

      <div aria-live="polite"><Transition name="toast"><p v-if="message" class="alert door-result" :class="kind" :role="kind === 'err' ? 'alert' : undefined">{{ message }}</p></Transition></div>

      <div v-if="lastResult" class="door-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M12 3 2 21h20L12 3z" /><path d="M12 12v9" /></svg> {{ lastResult.event?.title || '活動' }}</h2>
        <p class="door-name">{{ lastResult.staff_name || lastResult.email }}</p>
        <p class="meta"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(lastResult.event?.starts_at) }}<span v-if="lastResult.event?.location"> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ lastResult.event.location }}</span></p>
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
    <Teleport to="body">
      <Transition name="modal-scale">
        <div v-if="showLogoutModal" class="modal-overlay modal-transition" @click.self="!loggingOut && (showLogoutModal = false)">
          <div ref="logoutCardRef" class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="door-logout-modal-title">
            <h2 id="door-logout-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">登出？</h2>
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
.door-tools { display: flex; gap: .6rem; align-items: center; flex-wrap: wrap; }
.door-tool {
  font-size: .9rem;
  padding: .35rem .6rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface, transparent);
  color: var(--text);
  cursor: pointer;
}
.door-back { font-size: .95rem; color: var(--muted); }
.door-count { margin: .5rem 0 1.25rem; color: var(--muted); font-size: 1.05rem; }
.door-count strong { color: var(--text); font-size: 1.4rem; }
.door-today {
  border: 1px solid var(--border);
  border-radius: 16px;
  padding: 1rem 1.25rem;
  margin-bottom: 1.25rem;
}
.door-today h2 { margin: 0 0 .5rem; font-size: 1.15rem; }
.door-event { margin-top: .5rem; }
.door-event-title { font-size: 1.15rem; font-weight: 700; margin: .1rem 0; }
.door-event-count { font-size: 1.15rem; margin: .4rem 0; }
.door-event-count strong { font-size: 1.4rem; }
.door-recent ul { list-style: none; margin: 0; padding: 0; }
.door-recent li { padding: .3rem 0; border-bottom: 1px dashed var(--border); }
.door-recent li:last-child { border-bottom: none; }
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
