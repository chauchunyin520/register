<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })

const { isAdmin } = useAdminState()

// Reminder modal: confirm first, then the result shows inside the modal
// (not as an inline line under the button). Cancel just closes it.
const showReminderModal = ref(false)
const sendingReminder = ref(false)
const { cardRef: reminderCardRef, focusInitial: focusReminderModal } = useModalA11y({
  isOpen: () => showReminderModal.value,
  close: () => { showReminderModal.value = false },
  canClose: () => !sendingReminder.value
})
const reminderResult = ref('')
const reminderError = ref(false)

function askReminders() {
  reminderResult.value = ''
  reminderError.value = false
  showReminderModal.value = true
}

async function confirmReminders() {
  sendingReminder.value = true
  try {
    const r: any = await $fetch('/api/admin/reminders/send', { method: 'POST' })
    reminderResult.value = `已檢查 ${r.checkedEvents} 個活動，寄出 ${r.sent} 封提醒` + (r.failed > 0 ? `（失敗 ${r.failed} 封）` : '')
  } catch (e: any) {
    reminderError.value = true
    reminderResult.value = '寄送失敗：' + (e?.data?.statusMessage || e?.message || '未知錯誤')
  } finally {
    sendingReminder.value = false
    // The confirm button was removed by the phase change, so focus
    // fell back to body — pull it into the result phase.
    if (showReminderModal.value) nextTick(focusReminderModal)
  }
}

// Backup modal: download only after confirming.
const showBackupModal = ref(false)
const { cardRef: backupCardRef } = useModalA11y({
  isOpen: () => showBackupModal.value,
  close: () => { showBackupModal.value = false }
})
function confirmBackup() {
  showBackupModal.value = false
  const a = document.createElement('a')
  a.href = '/api/admin/backup'
  a.download = ''
  document.body.appendChild(a)
  a.click()
  a.remove()
}

// Logout asks first, so a stray click never signs staff out mid-task.
// The modal only closes once the request succeeds: a failed logout
// keeps the modal open with the error shown, instead of closing first
// and failing silently (unhandled rejection, still logged in).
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

// Dashboard counts, loaded client-side after mount (same pattern as the
// live board): upcoming events, and today's expected / checked-in totals.
// A failed load shows 載入失敗 — never a permanent 載入中…, and
// 「今日冇活動」 only when there really is no event today (an event
// with nobody confirmed yet still shows 應到 0).
const dashCounts = ref<{ upcoming: number, todayEvents: number, todayExpected: number, todayCheckedIn: number } | null>(null)
const dashFailed = ref(false)

// Calendar date (yyyy-MM-dd) of a datetime in Hong Kong time; null for an
// invalid date so one corrupt starts_at never breaks the dashboard.
function hkDate(d: string | number | Date): string | null {
  const t = new Date(d)
  if (isNaN(t.getTime())) return null
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
}

let dashTimer: any = null

async function loadDashCounts() {
  try {
    const events = await $fetch<any[]>('/api/admin/events')
    const today = hkDate(Date.now())
    if (!today) { dashFailed.value = true; return }
    const upcoming = events.filter((e: any) => {
      if (e.status === 'cancelled') return false
      const d = hkDate(e.starts_at)
      return !!d && d >= today
    }).length
    const todayEvents = events.filter((e: any) => e.status !== 'cancelled' && hkDate(e.starts_at) === today)
    let todayExpected = 0
    let todayCheckedIn = 0
    for (const ev of todayEvents) {
      const rows = await $fetch<any[]>('/api/admin/registrations', { query: { eventId: ev.id } })
      todayCheckedIn += rows.filter((r: any) => r.status === 'checked_in').length
      todayExpected += rows.filter((r: any) => r.status === 'checked_in' || r.status === 'confirmed').length
    }
    dashCounts.value = { upcoming, todayEvents: todayEvents.length, todayExpected, todayCheckedIn }
    dashFailed.value = false
  } catch {
    // Say the counts failed instead of leaving 載入中… up forever;
    // the cards still work as links. A failed poll keeps the last
    // good numbers — dashFailed only shows while there are none.
    dashFailed.value = true
  }
}

onMounted(() => {
  // Same 10s cadence as the live board: on event day the numbers
  // must move while the page is open, not freeze at load time.
  loadDashCounts()
  dashTimer = setInterval(() => { if (!document.hidden) loadDashCounts() }, 10000)
})
onBeforeUnmount(() => { if (dashTimer) clearInterval(dashTimer) })
</script>

<template>
  <main class="container">
    <section class="hero">
      <h1>管理後台</h1>
      <p>你已登入。以下功能只有工作人員先用到，公開頁面唔會顯示。</p>
    </section>
    <section class="event-grid dash-grid">
      <article class="event-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></svg> 工作人員簽到</h2>
        <p class="desc">用手機鏡頭掃描參加者 QR code，或者貼上 QR 內容簽到。</p>
        <NuxtLink class="btn" to="/admin/checkin">去簽到</NuxtLink>
      </article>
      <article class="event-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><rect x="3" y="3" width="18" height="18" rx="1" /><circle cx="14.5" cy="12" r="0.5" /></svg> 門口簽到</h2>
        <p class="desc">門口專用精簡版：大鏡頭、大字結果，掃完自動重開鏡頭等下一位，啱擺喺門口部機。</p>
        <NuxtLink class="btn" to="/door">去門口簽到</NuxtLink>
      </article>
      <article class="event-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M12 3 2 21h20L12 3z" /><path d="M12 12v9" /></svg> 活動管理</h2>
        <p class="desc">新增活動、改時間地點名額同狀態、上載海報，全部喺呢度處理。</p>
        <p v-if="dashCounts" class="dash-count">未開始活動：{{ dashCounts.upcoming }} 個</p>
        <p v-else-if="dashFailed" class="dash-count muted">載入失敗</p>
        <p v-else class="dash-count muted">載入中…</p>
        <NuxtLink class="btn" to="/admin/events">管理活動</NuxtLink>
      </article>
      <article class="event-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><circle cx="12" cy="12" r="2" /><path d="M7.5 7.5a6 6 0 0 0 0 9" /><path d="M16.5 7.5a6 6 0 0 1 0 9" /><path d="M4.5 4.5a10 10 0 0 0 0 15" /><path d="M19.5 4.5a10 10 0 0 1 0 15" /></svg> 即時簽到情況</h2>
        <p class="desc">活動進行期間，睇已簽到、未到同出席率，每 10 秒自動更新。</p>
        <p v-if="dashCounts && dashCounts.todayEvents > 0" class="dash-count">今日應到 {{ dashCounts.todayExpected }} 人 · 已簽到 {{ dashCounts.todayCheckedIn }} 人</p>
        <p v-else-if="dashCounts" class="dash-count muted">今日冇活動</p>
        <p v-else-if="dashFailed" class="dash-count muted">載入失敗</p>
        <p v-else class="dash-count muted">載入中…</p>
        <NuxtLink class="btn" to="/admin/live">睇即時情況</NuxtLink>
      </article>
      <article class="event-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><rect x="8" y="2" width="8" height="4" rx="1" /></svg> 報名名單</h2>
        <p class="desc">睇每個活動嘅報名名單、簽到狀態，仲可以匯出 CSV。</p>
        <NuxtLink class="btn" to="/admin/registrations">睇名單</NuxtLink>
      </article>
      <article class="event-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M22 6l-10 7L2 6" /></svg> 活動前提醒</h2>
        <p class="desc">按每個活動設定嘅提醒時間（24 小時／4 小時前）寄提醒信俾已確認參加者，每種提醒每人最多寄一次。</p>
        <button class="btn" :class="{ 'is-busy': sendingReminder }" :disabled="sendingReminder" @click="askReminders">{{ sendingReminder ? '寄送中…' : '寄出提醒' }}</button>
      </article>
      <article class="event-card">
        <h2><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" /><polyline points="17 21 17 13 7 13 7 21" /><polyline points="7 3 7 8 15 8" /></svg> 資料備份</h2>
        <p class="desc">一次過下載晒所有活動同報名紀錄（JSON，包括已歸檔同已取消），留底或者備份。</p>
        <button class="btn" @click="showBackupModal = true">下載備份 JSON</button>
      </article>
    </section>
    <p style="margin-top:1.5rem"><button class="btn secondary" @click="openLogout">登出</button></p>
    <Teleport to="body">
      <Transition name="modal-scale">
        <div v-if="showLogoutModal" class="modal-overlay modal-transition" @click.self="!loggingOut && (showLogoutModal = false)">
          <div ref="logoutCardRef" class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="dash-logout-modal-title">
            <h2 id="dash-logout-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">登出？</h2>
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
    <Teleport to="body">
      <Transition name="modal-scale">
        <div v-if="showReminderModal" class="modal-overlay modal-transition" @click.self="!sendingReminder && (showReminderModal = false)">
          <div ref="reminderCardRef" class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="reminder-modal-title">
            <template v-if="sendingReminder">
              <h2 id="reminder-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">正在寄送提醒…</h2>
              <p class="meta" style="margin:.2rem 0 1rem">檢查緊邊啲活動到提醒時間，請稍候，唔好關閉視窗。</p>
              <div class="progress-track" role="progressbar" aria-label="處理中"><div class="progress-bar" /></div>
            </template>
            <template v-else-if="reminderResult">
              <h2 id="reminder-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">{{ reminderError ? '寄送失敗' : '已檢查' }}</h2>
              <p class="meta" style="margin:.2rem 0 1.2rem">{{ reminderResult }}</p>
              <div style="display:flex;justify-content:flex-end;gap:.6rem">
                <button class="btn" data-modal-cancel @click="showReminderModal = false">關閉</button>
              </div>
            </template>
            <template v-else>
              <h2 id="reminder-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">寄出提醒？</h2>
              <p class="meta" style="margin:.2rem 0 1.2rem">檢查所有未開始活動，到咗提醒時間（24 小時／4 小時前）就寄提醒信俾已確認參加者。每種提醒每人最多寄一次。</p>
              <div style="display:flex;justify-content:flex-end;gap:.6rem">
                <button class="btn secondary" data-modal-cancel @click="showReminderModal = false">取消</button>
                <button class="btn" @click="confirmReminders">寄出提醒</button>
              </div>
            </template>
          </div>
        </div>
      </Transition>
    </Teleport>
    <Teleport to="body">
      <Transition name="modal-scale">
        <div v-if="showBackupModal" class="modal-overlay modal-transition" @click.self="showBackupModal = false">
          <div ref="backupCardRef" class="modal-card" role="alertdialog" aria-modal="true" aria-labelledby="backup-modal-title">
            <h2 id="backup-modal-title" style="margin:.1rem 0 .5rem;font-size:1.15rem">下載備份？</h2>
            <p class="meta" style="margin:.2rem 0 1.2rem">下載所有活動同報名紀錄（JSON，包括已歸檔同已取消），留底或者備份。海報檔案本身唔包括在內。</p>
            <div style="display:flex;justify-content:flex-end;gap:.6rem">
              <button class="btn secondary" data-modal-cancel @click="showBackupModal = false">取消</button>
              <button class="btn" @click="confirmBackup">下載備份</button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
  </main>
</template>

<style scoped>
.dash-count { color: var(--brand); font-weight: 600; font-size: 1.05rem; margin: -.25rem 0 0; }
.dash-count.muted { color: var(--muted); font-weight: 400; }
</style>
