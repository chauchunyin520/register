<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: false })
import { fmtDateTime } from '../../shared/dates'

const route = useRoute()
const eventId = computed(() => String(route.query.eventId || ''))

const { data: events, error: eventsError } = await useFetch<any[]>('/api/admin/events', { query: { includeArchived: '1', includeDrafts: '1' } })
const ev = computed(() => events.value?.find((e: any) => e.id === eventId.value))

const { data: rows, error: rowsError } = await useFetch<any[]>('/api/admin/registrations', {
  query: computed(() => ({ eventId: eventId.value }))
})

// Never auto-print an empty or wrong roster: a failed load, a missing
// eventId, or an event that is not in the admin list (deleted) shows a
// clear error instead. Only a complete roster prints. (An event with
// genuinely nobody confirmed still prints — that is a true empty list,
// not an error. Archived and draft events ARE in the list — the fetch
// above passes ?includeArchived=1&includeDrafts=1, so an archived or
// drafted event's roster prints.)
const loadFailed = computed(() => !eventId.value || !!eventsError.value || !!rowsError.value || !ev.value)

// Confirmed list = confirmed + already checked-in attendees.
const confirmed = computed(() => (rows.value || []).filter(
  r => r.status === 'confirmed' || r.status === 'checked_in'
))

const statusLabel: Record<string, string> = {
  confirmed: '已確認', checked_in: '已簽到'
}

function printPage() { window.print() }
onMounted(() => { if (!loadFailed.value) setTimeout(() => window.print(), 600) })
</script>

<template>
  <main class="print-wrap">
    <div class="no-print" style="margin-bottom:1rem;display:flex;gap:.75rem;align-items:center">
      <NuxtLink to="/admin/registrations">← 返回報名名單</NuxtLink>
      <button type="button" class="btn" @click="printPage"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-2px"><polyline points="6 9 6 2 18 2 18 9" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" /></svg> 列印／儲存 PDF</button>
      <span class="meta">撳「儲存 PDF」嗰陣喺列印視窗揀「另存為 PDF」就得。</span>
    </div>

    <template v-if="loadFailed">
      <h1 style="margin-bottom:.25rem">載入失敗</h1>
      <p class="alert err" role="alert">⚠️ 搵唔到呢個活動，或者名單載入失敗，唔會自動列印。請返去報名名單重新揀活動再試。</p>
    </template>
    <template v-else>
    <h1 style="margin-bottom:.25rem">{{ ev?.title || '活動' }} — 確認名單</h1>
    <p class="meta" style="margin:.15rem 0">
      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDateTime(ev?.starts_at) }}<span v-if="ev?.location"> · <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ ev.location }}</span>
      · 共 {{ confirmed.length }} 人
    </p>

    <table class="roster">
      <thead>
        <tr>
          <th style="width:3rem">#</th>
          <th>姓名</th>
          <th>電郵</th>
          <th>組別</th>
          <th>單位代碼</th>
          <th>職系</th>
          <th>狀態</th>
          <th style="width:4.5rem">簽到</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(r, i) in confirmed" :key="r.id">
          <td>{{ i + 1 }}</td>
          <td>{{ r.staff_name || '—' }}</td>
          <td>{{ r.email }}</td>
          <td>{{ r.group_name || '—' }}</td>
          <td>{{ r.unit_code || '—' }}</td>
          <td>{{ r.grade || '—' }}</td>
          <td>{{ statusLabel[r.status] || r.status }}</td>
          <td style="text-align:center;font-size:1.1rem">{{ r.status === 'checked_in' ? '✓' : '☐' }}</td>
        </tr>
        <tr v-if="!confirmed.length">
          <td colspan="8" style="color:#666">暫時未有確認名單</td>
        </tr>
      </tbody>
    </table>
    </template>
  </main>
</template>

<style scoped>
.print-wrap { max-width: 900px; margin: 0 auto; padding: 1.5rem; background: #fff; color: #1d1d1f; }
.roster { border-collapse: collapse; width: 100%; font-size: .92rem; margin-top: 1rem; }
.roster th, .roster td { border: 1px solid #bbb; padding: .45rem .6rem; text-align: left; overflow-wrap: anywhere; }
.print-wrap h1, .print-wrap .meta { overflow-wrap: anywhere; }
.roster th { background: #f2f2f2; }
@media print {
  .no-print { display: none !important; }
  .print-wrap { padding: 0; max-width: none; }
}
</style>
