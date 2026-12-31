<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })
import { fmtDateTime } from '../../shared/dates'

const { data: adminEvents, error: eventsError } = await useFetch<any[]>('/api/admin/events', { query: { includeArchived: '1', includeDrafts: '1' } })
const eventId = ref('')
const rows = ref<any[]>([])
const loading = ref(false)
// A failed load must not look like an event with zero participants.
const loadError = ref('')

const ev = computed(() => (adminEvents.value || []).find((e: any) => e.id === eventId.value))

// Only confirmed + checked-in count as attending for the breakdowns.
const attending = computed(() => rows.value.filter(r => r.status === 'confirmed' || r.status === 'checked_in'))
const checkedIn = computed(() => rows.value.filter(r => r.status === 'checked_in'))
const waitlisted = computed(() => rows.value.filter(r => r.status === 'waitlisted'))
const cancelled = computed(() => rows.value.filter(r => r.status === 'cancelled'))
const attendanceRate = computed(() => attending.value.length
  ? Math.round(checkedIn.value.length / attending.value.length * 100) : 0)

function breakdown(key: string) {
  const m = new Map<string, number>()
  for (const r of attending.value) {
    const k = r[key] || '未填'
    m.set(k, (m.get(k) || 0) + 1)
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}
const byGroup = computed(() => breakdown('group_name'))
const byUnit = computed(() => breakdown('unit_code'))
const byGrade = computed(() => breakdown('grade'))

// Each breakdown scales to its own max, so bars within a group are
// comparable even when groups differ greatly in size.
function blockMax(data: [string, number][]): number {
  return Math.max(1, ...data.map(x => x[1]))
}

// Session expired (the admin cookie lasts 8 hours): send the admin back
// to login, returning here after login — same 401 check as the events
// page (pages/admin/events.vue). Client-side only: a server-side 401 is
// not proof the session is gone — the middleware already guards the page.
function kickToLogin(e: any): boolean {
  if (!import.meta.client) return false
  const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
  if (status === 401) {
    navigateTo('/login?redirect=/admin/stats')
    return true
  }
  return false
}

// Request sequencing: a slow reply for the previous event must never
// overwrite the current one's numbers. Only the latest load writes.
let loadSeq = 0
async function load() {
  if (!eventId.value) return
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  try {
    const data = await $fetch<any[]>('/api/admin/registrations', { query: { eventId: eventId.value } })
    if (seq !== loadSeq) return
    rows.value = data
  } catch (e: any) {
    if (seq !== loadSeq) return
    // On 401 the session is gone: go to login instead of leaving a
    // load-failed state whose retry button can never succeed.
    if (kickToLogin(e)) return
    rows.value = []
    loadError.value = e?.data?.statusMessage || '載入失敗'
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(eventId, load)
onMounted(() => {
  const sorted = [...(adminEvents.value || [])].sort((a: any, b: any) => String(b.starts_at).localeCompare(String(a.starts_at)))
  if (sorted.length) eventId.value = sorted[0].id
})
</script>

<template>
  <main class="container">
    <section class="hero">
      <h1><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><line x1="12" y1="20" x2="12" y2="10" /><line x1="18" y1="20" x2="18" y2="4" /><line x1="6" y1="20" x2="6" y2="16" /></svg> 參加者統計</h1>
      <p>以已確認＋已簽到嘅參加者計，睇邊個組別、單位、職系嚟咗幾多人。</p>
    </section>

    <label class="field" style="max-width:420px">
      活動
      <select v-model="eventId" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
        <option value="" disabled>請選擇活動</option>
        <option v-for="e in adminEvents" :key="e.id" :value="e.id">{{ e.title }}{{ e.archived ? '（已歸檔）' : '' }}{{ e.draft ? '（草稿）' : '' }}</option>
      </select>
    </label>
    <p v-if="eventsError" class="alert err">⚠️ 活動列表載入失敗，請重新整理頁面再試。</p>

    <div v-if="eventId && !loading && loadError" style="margin-top:1rem">
      <p class="alert err">⚠️ 統計數據載入失敗：{{ loadError }}（唔代表呢個活動無人報名）</p>
      <button type="button" class="btn secondary sm" @click="load">再試一次</button>
    </div>
    <template v-if="eventId && !loading && !loadError">
      <p v-if="ev" class="meta"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(ev.starts_at) }}<span v-if="ev.location"> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ ev.location }}</span> · 名額 {{ ev.capacity }}</p>

      <div style="display:flex;gap:1.5rem;flex-wrap:wrap;font-size:1.05rem;margin:.8rem 0 1.2rem">
        <span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></svg> 參加者 <strong>{{ attending.length }}</strong></span>
        <span>✅ 已簽到 <strong>{{ checkedIn.length }}</strong>（出席率 {{ attendanceRate }}%）</span>
        <span>⏳ 候補 <strong>{{ waitlisted.length }}</strong></span>
        <span>❌ 已取消 <strong>{{ cancelled.length }}</strong></span>
      </div>

      <div style="display:grid;grid-template-columns:1fr;gap:1.75rem">
        <section v-for="blk in [{title:'組別', data: byGroup},{title:'單位代碼', data: byUnit},{title:'職系', data: byGrade}]" :key="blk.title" class="stat-block">
          <h2 style="margin:.1rem 0 1rem;font-size:1.15rem">{{ blk.title }}</h2>
          <p v-if="!blk.data.length" class="meta">暫時未有數據</p>
          <div v-for="[label, n] in blk.data" :key="label" style="display:flex;align-items:center;gap:.8rem;margin-bottom:.9rem">
            <span style="min-width:110px;flex-shrink:0;font-size:1.1rem">{{ label }}</span>
            <div class="seats" style="flex:1"><div class="bar" style="height:22px"><i :style="{ width: Math.round(n / blockMax(blk.data) * 100) + '%' }" /></div></div>
            <strong style="min-width:56px;flex-shrink:0;text-align:right;font-size:1.1rem">{{ n }} 人</strong>
          </div>
        </section>
      </div>
    </template>
    <p v-if="loading" class="meta">載入緊…</p>
  </main>
</template>

<style scoped>
/* No cards for the breakdowns — groups are separated by a hairline. */
.stat-block + .stat-block { border-top: 1px solid var(--border); padding-top: 1.5rem; }
</style>
