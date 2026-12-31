<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })
import { fmtDateTime, fmtDateTimeShort } from '../../shared/dates'

// Live check-in board: polls the registrations API every 10 seconds.
const { data: adminEvents, error: eventsError, refresh: refreshEvents } = await useFetch<any[]>('/api/admin/events')
const liveEventId = ref('')
const liveRows = ref<any[]>([])
const liveUpdated = ref('')
const liveTimer = ref<any>(null)
// A failed load must not look like an event where nobody has arrived.
const liveLoadFailed = ref(false)

const statusLabel: Record<string, string> = { open: '開放報名', closed: '已截止', cancelled: '已取消' }
const statusBadge: Record<string, string> = { open: 'badge-open', closed: 'badge-closed', cancelled: 'badge-cancelled' }

// Calendar date (yyyy-MM-dd) of a datetime in Hong Kong time; null for
// an invalid date so one corrupt starts_at never breaks the board.
function hkDate(d: string | number | Date): string | null {
  const t = new Date(d)
  if (isNaN(t.getTime())) return null
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Hong_Kong', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
}

// Day status by the start day in HKT: future → 未開始, today → 已開始,
// past → 已結束. Cancelled, archived and draft events never show one.
function liveDayStatus(e: any): 'upcoming' | 'started' | 'ended' | null {
  if (e.status === 'cancelled' || e.archived || e.draft || !e.starts_at) return null
  const startDay = hkDate(e.starts_at)
  if (!startDay) return null
  const today = hkDate(Date.now())
  if (startDay === today) return 'started'
  if (startDay < today) return 'ended'
  return 'upcoming'
}

// One-line status for the dropdown option: draft/archived first, then
// the registration status plus the day status when there is one.
function optionStatus(e: any): string {
  if (e.draft) return '草稿'
  if (e.archived) return '已歸檔'
  const parts = [statusLabel[e.status] || e.status]
  const day = liveDayStatus(e)
  if (day === 'upcoming') parts.push('未開始')
  else if (day === 'started') parts.push('已開始')
  else if (day === 'ended') parts.push('已結束')
  return parts.join(' · ')
}

// The live board only lists events that have not ended yet: start day
// in HKT is today or later, not cancelled, not archived, not draft.
// Everything else already has its place in the admin events list
// (已歸檔 / 草稿 / 已截止 / 已取消), so it does not belong here.
// Today counts as well: the board is used during the event day too.
const upcomingEvents = computed(() => (adminEvents.value || []).filter((e: any) => {
  const day = liveDayStatus(e)
  return day === 'upcoming' || day === 'started'
}))

const liveEvent = computed(() => (upcomingEvents.value || []).find((e: any) => e.id === liveEventId.value))
const checkedIn = computed(() => liveRows.value.filter(r => r.status === 'checked_in'))
const pending = computed(() => liveRows.value.filter(r => r.status === 'confirmed'))
const waitlisted = computed(() => liveRows.value.filter(r => r.status === 'waitlisted'))
const expected = computed(() => checkedIn.value.length + pending.value.length)
const pct = computed(() => expected.value ? Math.round(checkedIn.value.length / expected.value * 100) : 0)
const recent = computed(() => [...checkedIn.value]
  .sort((a, b) => String(b.checked_in_at || '').localeCompare(String(a.checked_in_at || '')))
  .slice(0, 8))

// Session expired (the admin cookie lasts 8 hours): send the admin back
// to login, returning here after login — same 401 check as the events
// page (pages/admin/events.vue). Client-side only: a server-side 401 is
// not proof the session is gone — the middleware already guards the page.
function kickToLogin(e: any): boolean {
  if (!import.meta.client) return false
  const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
  if (status === 401) {
    navigateTo('/login?redirect=/admin/live')
    return true
  }
  return false
}

// Request sequencing: polls and event switches overlap — a slow reply
// for the previous event (or an older poll) must never overwrite the
// current data. Only the latest load may write state.
let loadSeq = 0
async function loadLive() {
  if (!liveEventId.value) return
  const seq = ++loadSeq
  try {
    const data = await $fetch<any[]>('/api/admin/registrations', { query: { eventId: liveEventId.value } })
    if (seq !== loadSeq) return
    liveRows.value = data
    liveLoadFailed.value = false
    liveUpdated.value = new Date().toLocaleTimeString('zh-HK', { timeZone: 'Asia/Hong_Kong', hour12: false })
  } catch (e: any) {
    if (seq !== loadSeq) return
    // On 401 the session is gone: go to login instead of leaving a
    // load-failed state whose retry button can never succeed.
    if (kickToLogin(e)) return
    // Keep last data on a failed poll, but say so — and if there is no
    // data for this event yet, the template shows an error, not zeros.
    liveLoadFailed.value = true
  }
}

watch(liveEventId, () => {
  // New event: clear the previous one's rows so they never show under
  // the new title while loading, or if the load then fails.
  liveRows.value = []
  liveLoadFailed.value = false
  loadLive()
})
// The selected event can expire while the board is open (past
// midnight): once it leaves the upcoming list, drop the selection so
// the old numbers stop showing and polling stops asking about it —
// the empty state (「暫時未有未開始嘅活動」) shows instead. The
// events list is refreshed on the same 10s tick so the expiry is
// actually noticed; without the refresh the list never changes.
watch(upcomingEvents, (list) => {
  if (liveEventId.value && !(list || []).some((e: any) => e.id === liveEventId.value)) {
    liveEventId.value = ''
  }
})
onMounted(() => {
  // Auto-select the earliest event actually open for check-in.
  const open = (upcomingEvents.value || []).filter((e: any) => e.status === 'open')
    .sort((a: any, b: any) => String(a.starts_at).localeCompare(String(b.starts_at)))
  if (open.length) liveEventId.value = open[0].id
  liveTimer.value = setInterval(() => { if (!document.hidden) { loadLive(); refreshEvents() } }, 10000)
})
onBeforeUnmount(() => { if (liveTimer.value) clearInterval(liveTimer.value) })
</script>

<template>
  <main class="container">
    <section class="hero">
      <h1><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><circle cx="12" cy="12" r="2" /><path d="M7.5 7.5a6 6 0 0 0 0 9" /><path d="M16.5 7.5a6 6 0 0 1 0 9" /><path d="M4.5 4.5a10 10 0 0 0 0 15" /><path d="M19.5 4.5a10 10 0 0 1 0 15" /></svg> 即時簽到情況</h1>
      <p>每 10 秒自動更新<span v-if="liveUpdated"> · 最後更新 {{ liveUpdated }}</span>。活動進行期間開住呢頁就得。</p>
    </section>
    <section class="panel" style="max-width:none">
      <label class="field" style="max-width:420px">
        活動
        <select v-model="liveEventId" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
          <option value="" disabled>請選擇活動</option>
          <option v-for="e in upcomingEvents" :key="e.id" :value="e.id">{{ e.title }}（{{ optionStatus(e) }}）</option>
        </select>
      </label>
      <p v-if="eventsError" class="alert err">⚠️ 活動列表載入失敗，請重新整理頁面再試。</p>
      <p v-else-if="!upcomingEvents.length" class="meta">暫時未有未開始嘅活動</p>
      <template v-if="liveEventId">
        <p v-if="liveEvent" class="meta"><span class="status-badge" :class="statusBadge[liveEvent.status] || ''">{{ statusLabel[liveEvent.status] || liveEvent.status }}</span><span v-if="liveEvent.archived" class="status-badge badge-archived" style="margin-left:.4rem">已歸檔</span><span v-if="liveEvent.draft" class="status-badge badge-draft" style="margin-left:.4rem"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" /></svg> 草稿</span><span v-if="liveDayStatus(liveEvent) === 'upcoming'" class="status-badge badge-upcoming" style="margin-left:.4rem">未開始</span><span v-else-if="liveDayStatus(liveEvent) === 'started'" class="live-ind" style="margin-left:.4rem"><span class="live-btn" aria-label="活動已開始">▶</span>已開始</span><span v-else-if="liveDayStatus(liveEvent) === 'ended'" class="status-badge badge-ended" style="margin-left:.4rem">已結束</span> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(liveEvent.starts_at) }}<span v-if="liveEvent.location"> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ liveEvent.location }}</span></p>
        <p v-if="liveLoadFailed && !liveRows.length" class="alert err">⚠️ 簽到數據載入失敗，唔代表未有人簽到。 <button type="button" class="btn secondary sm" @click="loadLive">再試一次</button></p>
        <template v-else>
        <p v-if="liveLoadFailed" class="meta">⚠️ 更新失敗，顯示緊上次數據</p>
        <div style="display:flex;gap:1.5rem;flex-wrap:wrap;font-size:1.1rem;margin:.5rem 0">
          <span>✅ 已簽到 <strong>{{ checkedIn.length }}</strong></span>
          <span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> 未到 <strong>{{ pending.length }}</strong></span>
          <span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg> 應到 <strong>{{ expected }}</strong></span>
          <span>⏳ 候補 <strong>{{ waitlisted.length }}</strong></span>
          <span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><line x1="12" y1="20" x2="12" y2="10" /><line x1="18" y1="20" x2="18" y2="4" /><line x1="6" y1="20" x2="6" y2="16" /></svg> 出席率 <strong>{{ pct }}%</strong></span>
        </div>
        <div class="seats" style="max-width:520px"><div class="bar" style="height:9px"><i :style="{ width: pct + '%' }" /></div></div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1.25rem;margin-top:1.1rem">
          <div>
            <h3 style="margin:.2rem 0 .5rem;font-size:1rem"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></svg> 最近簽到</h3>
            <p v-if="!recent.length" class="meta">暫時未有人簽到</p>
            <ul style="list-style:none;margin:0;padding:0">
              <li v-for="r in recent" :key="r.id" style="padding:.35rem 0;border-bottom:1px dashed var(--border)">
                <strong>{{ r.staff_name || r.email }}</strong>
                <span class="meta"> · {{ r.group_name || '' }} {{ r.unit_code || '' }} · {{ fmtDateTimeShort(r.checked_in_at) }}</span>
              </li>
            </ul>
          </div>
          <div>
            <h3 style="margin:.2rem 0 .5rem;font-size:1rem"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> 未到名單</h3>
            <p v-if="!pending.length" class="meta">全部已簽到 🎉</p>
            <ul style="list-style:none;margin:0;padding:0">
              <li v-for="r in pending" :key="r.id" style="padding:.35rem 0;border-bottom:1px dashed var(--border)">
                <strong>{{ r.staff_name || r.email }}</strong>
                <span class="meta"> · {{ r.group_name || '' }} {{ r.unit_code || '' }}</span>
              </li>
            </ul>
          </div>
        </div>
        </template>
      </template>
    </section>
  </main>
</template>

<style scoped>
.status-badge {
  display: inline-block;
  padding: .1rem .6rem;
  border-radius: 999px;
  font-size: .85rem;
  font-weight: 700;
  line-height: 1.5;
  vertical-align: middle;
}
.badge-open { background: var(--ok-bg); color: var(--ok); }
.badge-closed { background: var(--warn-bg); color: var(--warn); }
.badge-cancelled { background: var(--err-bg); color: var(--err); }
.badge-draft { background: var(--bg); color: var(--muted); border: 1px solid var(--border); }
.badge-ended { background: var(--bg); color: var(--muted); border: 1px solid var(--border); }
.badge-archived { background: var(--bg); color: var(--muted); border: 1px solid var(--border); }
.badge-upcoming { background: var(--bg); color: var(--muted); border: 1px solid var(--border); }
/* Round "started" indicator: a green circular button with a pulsing ring. */
.live-ind { display: inline-flex; align-items: center; gap: .35rem; color: var(--ok); font-weight: 700; vertical-align: middle; }
.live-btn { display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 50%; background: #22c55e; color: #fff; font-size: .7rem; line-height: 1; animation: live-pulse 1.6s infinite; }
@keyframes live-pulse {
  0% { box-shadow: 0 0 0 0 rgba(34, 197, 94, .45); }
  70% { box-shadow: 0 0 0 8px rgba(34, 197, 94, 0); }
  100% { box-shadow: 0 0 0 0 rgba(34, 197, 94, 0); }
}
@media (prefers-reduced-motion: reduce) { .live-btn { animation: none; } }
</style>
