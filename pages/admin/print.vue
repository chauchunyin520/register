<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: false })
import { fmtDateTime } from '../../shared/dates'

const route = useRoute()
const eventId = computed(() => String(route.query.eventId || ''))

const { data: events } = await useFetch<any[]>('/api/admin/events')
const ev = computed(() => events.value?.find((e: any) => e.id === eventId.value))

const { data: rows } = await useFetch<any[]>('/api/admin/registrations', {
  query: computed(() => ({ eventId: eventId.value }))
})

// Confirmed list = confirmed + already checked-in attendees.
const confirmed = computed(() => (rows.value || []).filter(
  r => r.status === 'confirmed' || r.status === 'checked_in'
))

const statusLabel: Record<string, string> = {
  confirmed: '已確認', checked_in: '已簽到'
}

function printPage() { window.print() }
onMounted(() => { setTimeout(() => window.print(), 600) })
</script>

<template>
  <main class="print-wrap">
    <div class="no-print" style="margin-bottom:1rem;display:flex;gap:.75rem;align-items:center">
      <NuxtLink to="/admin/registrations">← 返回報名名單</NuxtLink>
      <button type="button" class="btn" @click="printPage">🖨️ 列印／儲存 PDF</button>
      <span class="meta">撳「儲存 PDF」嗰陣喺列印視窗揀「另存為 PDF」就得。</span>
    </div>

    <h1 style="margin-bottom:.25rem">{{ ev?.title || '活動' }} — 確認名單</h1>
    <p class="meta" style="margin:.15rem 0">
      🕐 {{ fmtDateTime(ev?.starts_at) }}<span v-if="ev?.location"> · 📍 {{ ev.location }}</span>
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
  </main>
</template>

<style scoped>
.print-wrap { max-width: 900px; margin: 0 auto; padding: 1.5rem; background: #fff; }
.roster { border-collapse: collapse; width: 100%; font-size: .92rem; margin-top: 1rem; }
.roster th, .roster td { border: 1px solid #bbb; padding: .45rem .6rem; text-align: left; }
.roster th { background: #f2f2f2; }
@media print {
  .no-print { display: none !important; }
  .print-wrap { padding: 0; max-width: none; }
}
</style>
