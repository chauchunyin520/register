<script setup lang="ts">
import { fmtDateTime as fmtDate, hkDayMonth } from '../shared/dates'
const page = ref(1)
const limit = 10
const { data, error, refresh } = await useFetch('/api/events', { query: { page, limit } })
const events = computed(() => data.value?.events || [])
const total = computed(() => data.value?.total || 0)
const totalPages = computed(() => data.value?.totalPages || 1)
// The server clamps out-of-range pages (e.g. events ended while the
// visitor was on page 2): take the page it actually returned, so the
// label and the 上一頁/下一頁 buttons match the data on screen.
watch(() => data.value?.page, (p) => {
  if (typeof p === 'number' && p !== page.value) page.value = p
}, { immediate: true })
// Calendar badge parts (HKT day + month) attached once per event, so the
// template does not recompute them for every badge field.
const eventsWithBadge = computed(() => events.value.map((e: any) => ({ ...e, badge: hkDayMonth(e.starts_at) })))

function pct(e: any) {
  if (!e.capacity) return 0
  return Math.min(100, Math.round(((e.capacity - e.seatsLeft) / e.capacity) * 100))
}
</script>

<template>
  <main class="container">
    <section class="hero">
      <h1>活動報名</h1>
      <p>揀一個活動，填寫資料就完成報名，唔使註冊帳號。</p>
      <p v-if="total > 0" class="meta" style="margin-top:.4rem">現正開放報名：{{ total }} 個活動</p>
    </section>

    <section class="steps" aria-label="報名流程">
      <div class="step"><span class="num">1</span><div><b>揀活動</b><span class="desc">揀一個想參加嘅活動</span></div></div>
      <div class="step"><span class="num">2</span><div><b>填資料</b><span class="desc">唔使註冊帳號，填姓名、電郵同組別資料就完成報名</span></div></div>
      <div class="step"><span class="num">3</span><div><b>出示 QR 簽到</b><span class="desc">報名成功會出 QR code，活動當日出示簽到</span></div></div>
    </section>

    <div v-if="error" class="empty">
      <span class="icon">⚠️</span>
      載入活動失敗，請檢查網絡後再試。
      <button type="button" class="btn secondary" style="margin-top:.75rem" @click="refresh()">再試一次</button>
    </div>

    <div v-else-if="!events?.length" class="empty">
      <span class="icon">📭</span>
      暫時未有開放報名的活動，請稍後再嚟睇下。
    </div>

    <section v-else class="event-grid">
      <article v-for="e in eventsWithBadge" :key="e.id" class="event-card">
        <div v-if="e.poster_key" class="poster-wrap">
          <img :src="`/api/events/${e.id}/poster?k=${encodeURIComponent(e.poster_key)}`" :alt="e.title" class="poster" loading="lazy" />
          <div v-if="e.badge" class="date-badge"><b>{{ e.badge.day }}</b><span>{{ e.badge.month }}</span></div>
        </div>
        <div class="card-main">
          <h2>{{ e.title }}</h2>
          <p class="meta"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg> {{ fmtDate(e.starts_at) }}</p>
          <p v-if="e.location" class="meta"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-5.5-7-11a7 7 0 0 1 14 0c0 5.5-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg> {{ e.location }}</p>
          <p v-if="e.description" class="desc">{{ e.description }}</p>
        </div>
        <div class="card-side">
          <div class="seats" :class="{ full: e.seatsLeft === 0, low: e.seatsLeft > 0 && e.seatsLeft <= 10 }">
            <span v-if="e.seatsLeft > 0">剩餘名額：{{ e.seatsLeft }} / {{ e.capacity }}</span>
            <span v-else>名額已滿，可加入候補</span>
            <div class="bar"><i :style="{ width: pct(e) + '%' }" /></div>
          </div>
          <NuxtLink class="btn" :to="`/events/${e.id}`">詳情及報名</NuxtLink>
        </div>
      </article>
    </section>

    <nav v-if="totalPages > 1" style="display:flex;align-items:center;justify-content:center;gap:1rem;margin-top:1.5rem">
      <button type="button" class="btn secondary" :disabled="page <= 1" @click="page--">← 上一頁</button>
      <span class="meta">第 {{ page }} 頁，共 {{ totalPages }} 頁（共 {{ total }} 個活動）</span>
      <button type="button" class="btn secondary" :disabled="page >= totalPages" @click="page++">下一頁 →</button>
    </nav>
  </main>
</template>
