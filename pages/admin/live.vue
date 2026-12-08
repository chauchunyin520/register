<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })
import { fmtDateTime, fmtDateTimeShort } from '../../shared/dates'

// Live check-in board: polls the registrations API every 10 seconds.
const { data: adminEvents } = await useFetch<any[]>('/api/admin/events')
const liveEventId = ref('')
const liveRows = ref<any[]>([])
const liveUpdated = ref('')
const liveTimer = ref<any>(null)

const liveEvent = computed(() => (adminEvents.value || []).find((e: any) => e.id === liveEventId.value))
const checkedIn = computed(() => liveRows.value.filter(r => r.status === 'checked_in'))
const pending = computed(() => liveRows.value.filter(r => r.status === 'confirmed'))
const waitlisted = computed(() => liveRows.value.filter(r => r.status === 'waitlisted'))
const expected = computed(() => checkedIn.value.length + pending.value.length)
const pct = computed(() => expected.value ? Math.round(checkedIn.value.length / expected.value * 100) : 0)
const recent = computed(() => [...checkedIn.value]
  .sort((a, b) => String(b.checked_in_at || '').localeCompare(String(a.checked_in_at || '')))
  .slice(0, 8))

async function loadLive() {
  if (!liveEventId.value) return
  try {
    liveRows.value = await $fetch<any[]>('/api/admin/registrations', { query: { eventId: liveEventId.value } })
    liveUpdated.value = new Date().toLocaleTimeString('zh-HK', { timeZone: 'Asia/Hong_Kong', hour12: false })
  } catch { /* keep last data on a failed poll */ }
}

watch(liveEventId, loadLive)
onMounted(() => {
  const open = (adminEvents.value || []).filter((e: any) => e.status === 'open')
    .sort((a: any, b: any) => String(a.starts_at).localeCompare(String(b.starts_at)))
  if (open.length) liveEventId.value = open[0].id
  liveTimer.value = setInterval(() => { if (!document.hidden) loadLive() }, 10000)
})
onBeforeUnmount(() => { if (liveTimer.value) clearInterval(liveTimer.value) })
</script>

<template>
  <main class="container">
    <section class="hero">
      <h1>📡 即時簽到情況</h1>
      <p>每 10 秒自動更新<span v-if="liveUpdated"> · 最後更新 {{ liveUpdated }}</span>。活動進行期間開住呢頁就得。</p>
    </section>
    <section class="panel" style="max-width:none">
      <label class="field" style="max-width:420px">
        活動
        <select v-model="liveEventId" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
          <option value="" disabled>請選擇活動</option>
          <option v-for="e in adminEvents" :key="e.id" :value="e.id">{{ e.title }}</option>
        </select>
      </label>
      <template v-if="liveEventId">
        <p v-if="liveEvent" class="meta">🕐 {{ fmtDateTime(liveEvent.starts_at) }}<span v-if="liveEvent.location"> · 📍 {{ liveEvent.location }}</span></p>
        <div style="display:flex;gap:1.5rem;flex-wrap:wrap;font-size:1.1rem;margin:.5rem 0">
          <span>✅ 已簽到 <strong>{{ checkedIn.length }}</strong></span>
          <span>🕐 未到 <strong>{{ pending.length }}</strong></span>
          <span>👥 應到 <strong>{{ expected }}</strong></span>
          <span>⏳ 候補 <strong>{{ waitlisted.length }}</strong></span>
          <span>📊 出席率 <strong>{{ pct }}%</strong></span>
        </div>
        <div class="seats" style="max-width:520px"><div class="bar" style="height:9px"><i :style="{ width: pct + '%' }" /></div></div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1.25rem;margin-top:1.1rem">
          <div>
            <h3 style="margin:.2rem 0 .5rem;font-size:1rem">🆕 最近簽到</h3>
            <p v-if="!recent.length" class="meta">暫時未有人簽到</p>
            <ul style="list-style:none;margin:0;padding:0">
              <li v-for="r in recent" :key="r.id" style="padding:.35rem 0;border-bottom:1px dashed var(--border)">
                <strong>{{ r.staff_name || r.email }}</strong>
                <span class="meta"> · {{ r.group_name || '' }} {{ r.unit_code || '' }} · {{ fmtDateTimeShort(r.checked_in_at) }}</span>
              </li>
            </ul>
          </div>
          <div>
            <h3 style="margin:.2rem 0 .5rem;font-size:1rem">🕐 未到名單</h3>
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
    </section>
  </main>
</template>
