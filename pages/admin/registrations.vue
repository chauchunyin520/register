<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })
import { fmtDateTimeShort } from '../../shared/dates'

const { data: events, error: eventsError, refresh: refreshEvents } = await useFetch<any[]>('/api/admin/events', { query: { includeArchived: '1', includeDrafts: '1' } })
const selectedId = ref('')
const rows = ref<any[]>([])
const { notice, error, flashNotice, flashError } = useToast()
const loading = ref(false)
// A real load failure gets its own error state with a retry; toast
// errors (status change, resend) must not hide the whole table.
const loadFailed = ref(false)
const resendingId = ref('')

const statusLabel: Record<string, string> = {
  confirmed: '已確認', waitlisted: '候補', cancelled: '已取消', checked_in: '已簽到'
}

// Session expired (the admin cookie lasts 8 hours): send the admin back
// to login, returning here after login — same 401 check as the events
// page (pages/admin/events.vue). Client-side only: a server-side 401 is
// not proof the session is gone — the middleware already guards the page.
function kickToLogin(e: any): boolean {
  if (!import.meta.client) return false
  const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
  if (status === 401) {
    navigateTo('/login?redirect=/admin/registrations')
    return true
  }
  return false
}

// The events dropdown fetch runs in setup (server + client): if it
// failed with a 401 the session is gone, so go to login instead of
// leaving a dropdown that can never list anything.
onMounted(() => { if (eventsError.value) kickToLogin(eventsError.value) })
async function retryEvents() {
  await refreshEvents()
  if (eventsError.value) kickToLogin(eventsError.value)
}

// Request sequencing: switching events quickly can land responses out
// of order — a slow reply for the previous event must never overwrite
// the current one's rows (status changes would then hit the wrong
// event's participants). Only the latest load may write state.
let loadSeq = 0
async function load() {
  if (!selectedId.value) return
  const seq = ++loadSeq
  page.value = 1
  loading.value = true
  loadFailed.value = false
  try {
    const data = await $fetch<any[]>('/api/admin/registrations', { query: { eventId: selectedId.value } })
    if (seq !== loadSeq) return
    rows.value = data
  } catch (e: any) {
    if (seq !== loadSeq) return
    // On 401 the session is gone: go to login instead of leaving a
    // load-failed state whose retry button can never succeed.
    if (kickToLogin(e)) return
    loadFailed.value = true
    rows.value = []
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(selectedId, load)

const csvUrl = computed(() => selectedId.value
  ? `/api/admin/registrations?eventId=${encodeURIComponent(selectedId.value)}&format=csv`
  : '')
const checkinsCsvUrl = computed(() => selectedId.value
  ? `/api/admin/checkins?eventId=${encodeURIComponent(selectedId.value)}&format=csv`
  : '')

const filter = ref('all')
const search = ref('')
const page = ref(1)
const PAGE_SIZE = 20
const statusOptions = ['confirmed', 'checked_in', 'waitlisted', 'cancelled']
const filteredRows = computed(() => filter.value === 'all'
  ? rows.value
  : rows.value.filter(r => r.status === filter.value))
const searchedRows = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return filteredRows.value
  return filteredRows.value.filter(r =>
    [r.staff_name, r.email, r.group_name, r.unit_code, r.grade]
      .some(v => String(v || '').toLowerCase().includes(q)))
})
const pageCount = computed(() => Math.max(1, Math.ceil(searchedRows.value.length / PAGE_SIZE)))
const pagedRows = computed(() => {
  const p = Math.min(page.value, pageCount.value)
  return searchedRows.value.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE)
})
const pageNumbers = computed(() => {
  const total = pageCount.value, cur = Math.min(page.value, total)
  const start = Math.max(1, Math.min(cur - 2, total - 4))
  const nums = []
  for (let i = start; i <= Math.min(total, start + 4); i++) nums.push(i)
  return nums
})
watch([filter, search], () => { page.value = 1 })
const counts = computed(() => {
  const c: Record<string, number> = { all: rows.value.length }
  for (const r of rows.value) c[r.status] = (c[r.status] || 0) + 1
  return c
})
const confirmedCount = computed(() => (counts.value.confirmed || 0) + (counts.value.checked_in || 0))

async function changeStatus(r: any, next: string) {
  if (next === r.status) return
  try {
    const updated: any = await $fetch(`/api/admin/registrations/${r.id}`, { method: 'PATCH', body: { status: next } })
    Object.assign(r, updated)
    if (updated.promoted) await load()
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '更改狀態失敗')
    await load()
  }
}

// Re-send the registration email (confirmation with QR, or the waitlist
// email for waitlisted rows). Cancelled rows have no valid QR, so the
// button is hidden for them — they should re-register instead.
async function resendEmail(r: any) {
  if (resendingId.value) return
  resendingId.value = r.id
  try {
    await $fetch(`/api/admin/registrations/${r.id}/resend`, { method: 'POST' })
    flashNotice(`✅ 已補發確認電郵俾 ${r.staff_name || r.email}`)
  } catch (e: any) {
    flashError(e?.data?.statusMessage || '補發失敗')
  } finally {
    resendingId.value = ''
  }
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/admin" class="btn secondary sm" style="margin-bottom:1rem">← 返回管理後台</NuxtLink>
    <section class="panel" style="max-width:none">
      <h1>報名名單</h1>
      <label class="field">
        活動
        <select v-model="selectedId" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
          <option value="" disabled>請選擇活動</option>
          <option v-for="e in events" :key="e.id" :value="e.id">{{ e.title }}{{ e.archived ? '（已歸檔）' : '' }}{{ e.draft ? '（草稿）' : '' }}</option>
        </select>
      </label>
      <p v-if="eventsError" class="alert err" role="alert">⚠️ 活動列表載入失敗，揀唔到活動。 <button type="button" class="btn secondary sm" @click="retryEvents">再試一次</button></p>

      <p v-if="loading" class="meta">載入緊…</p>
      <div aria-live="polite"><Transition name="toast"><p v-if="notice" class="alert ok">{{ notice }}</p></Transition></div>
      <div aria-live="polite"><Transition name="toast"><p v-if="error" class="alert err" role="alert">{{ error }}</p></Transition></div>

      <p v-if="selectedId && !loading && loadFailed" class="alert err" role="alert">⚠️ 報名名單載入失敗，唔代表呢個活動無人報名。 <button type="button" class="btn secondary sm" @click="load">再試一次</button></p>
      <template v-else-if="selectedId && !loading">
        <p class="meta">共 {{ rows.length }} 個報名 · 確認名單 {{ confirmedCount }} 人 · <a :href="csvUrl">下載 CSV</a> · <a :href="checkinsCsvUrl">下載簽到記錄 CSV</a> · <NuxtLink :to="`/admin/print?eventId=${selectedId}`" target="_blank">確認名單／下載 PDF</NuxtLink></p>
        <label class="field" style="margin:.6rem 0 0">
          搜尋
          <input v-model="search" type="search" placeholder="搜尋姓名、電郵、組別、單位、職系…" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:var(--surface)" />
        </label>
        <p class="meta" style="margin:.6rem 0 0">顯示 {{ searchedRows.length ? (Math.min(page, pageCount) - 1) * PAGE_SIZE + 1 : 0 }}–{{ Math.min(searchedRows.length, Math.min(page, pageCount) * PAGE_SIZE) }} 個，共 {{ searchedRows.length }} 個<span v-if="search.trim()">（已篩選）</span></p>
        <div style="display:flex;gap:.5rem;flex-wrap:wrap;margin:.6rem 0 1rem">
          <button v-for="f in [{k:'all',label:'全部'},{k:'confirmed',label:'已確認'},{k:'checked_in',label:'已簽到'},{k:'waitlisted',label:'候補'},{k:'cancelled',label:'已取消'}]" :key="f.k" type="button" :aria-pressed="filter === f.k"
            @click="filter = f.k"
            :style="`padding:.4rem .9rem;border-radius:999px;border:1px solid var(--border);cursor:pointer;${filter === f.k ? 'background:var(--brand);color:#fff;border-color:var(--brand)' : 'background:var(--surface)'}`">
            {{ f.label }}（{{ counts[f.k] || 0 }}）
          </button>
        </div>
        <div style="overflow-x:auto">
          <table style="border-collapse:collapse;width:100%;font-size:.92rem">
            <thead>
              <tr>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">姓名</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">電郵</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">組別</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">單位</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">職系</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">狀態</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">報名時間</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">簽到時間</th>
                <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">電郵</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in pagedRows" :key="r.id">
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.staff_name || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.email }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.group_name || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.unit_code || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.grade || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">
                  <select :value="r.status" @change="changeStatus(r, ($event.target as HTMLSelectElement).value)" style="padding:.3rem .4rem;border:1px solid var(--border);border-radius:8px;background:#fff">
                    <option v-for="st in statusOptions" :key="st" :value="st">{{ statusLabel[st] }}</option>
                  </select>
                </td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ fmtDateTimeShort(r.created_at) }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ fmtDateTimeShort(r.checked_in_at) }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">
                  <button v-if="r.status !== 'cancelled'" type="button" class="btn secondary" style="padding:.3rem .7rem" :class="{ 'is-busy': resendingId === r.id }" :disabled="!!resendingId" @click="resendEmail(r)" title="重寄確認電郵（連 QR code）俾呢位參加者"><span v-if="resendingId === r.id">寄緊…</span><span v-else><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M22 6l-10 7L2 6" /></svg> 補發</span></button>
                  <span v-else style="color:var(--muted)">—</span>
                </td>
              </tr>
              <tr v-if="!pagedRows.length">
                <td colspan="9" style="border:1px solid var(--border);padding:.45rem .6rem;color:var(--muted)">{{ search.trim() || filter !== 'all' ? '搵唔到符合嘅報名' : '暫時未有人報名' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="pageCount > 1" style="display:flex;gap:.4rem;align-items:center;justify-content:center;flex-wrap:wrap;margin-top:1rem">
          <button type="button" class="btn secondary" :disabled="page <= 1" style="padding:.4rem .9rem" @click="page--">‹ 上一頁</button>
          <button v-for="n in pageNumbers" :key="n" type="button" :style="`padding:.4rem .8rem;border-radius:8px;border:1px solid var(--border);cursor:pointer;${n === Math.min(page, pageCount) ? 'background:var(--brand);color:#fff;border-color:var(--brand)' : 'background:var(--surface)'}`" @click="page = n">{{ n }}</button>
          <button type="button" class="btn secondary" :disabled="page >= pageCount" style="padding:.4rem .9rem" @click="page++">下一頁 ›</button>
          <span class="meta">第 {{ Math.min(page, pageCount) }} / {{ pageCount }} 頁</span>
        </div>
      </template>
    </section>
  </main>
</template>
