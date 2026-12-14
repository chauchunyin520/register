<script setup lang="ts">
definePageMeta({ middleware: 'admin', layout: 'admin' })

const rows = ref<any[]>([])
const error = ref('')
const loading = ref(true)
const labels: Record<string, string> = {
  event_create: '新增活動',
  event_update: '更新活動',
  event_delete: '刪除活動',
  event_duplicate: '複製活動',
  event_archive: '歸檔活動',
  event_draft: '草稿／發布',
  registration_status: '更改報名狀態',
  registration_resend: '補發確認電郵',
  email_failed: '電郵發送失敗',
  reminders_send: '寄出活動前提醒',
  backup_download: '下載資料備份'
}
function fmtTime(iso: string) {
  const d = new Date(iso)
  return isNaN(d.getTime()) ? iso : d.toLocaleString('zh-HK', {
    timeZone: 'Asia/Hong_Kong', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false
  })
}
// On the server (refresh / deep link), $fetch does not forward the
// browser's cookies by itself — pass the request cookie header
// explicitly, like pages/admin/events.vue load() does, or every SSR
// hit would 401 and show 載入失敗. A client-side 401 means the
// session really is gone: go to login and come back here after.
const headers = import.meta.server ? useRequestHeaders(['cookie']) : undefined
try {
  rows.value = await $fetch<any[]>('/api/admin/audit', { headers })
} catch (e: any) {
  const status = e?.response?.status ?? e?.data?.statusCode ?? e?.statusCode
  if (import.meta.client && status === 401) {
    await navigateTo('/login?redirect=/admin/audit')
  } else {
    error.value = e?.data?.statusMessage || '載入失敗'
  }
} finally {
  loading.value = false
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/admin" class="btn secondary sm" style="margin-bottom:1rem">← 返回管理後台</NuxtLink>
    <section class="panel" style="max-width:760px">
      <h1><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" /></svg> 操作記錄</h1>
      <p class="meta">記錄管理員做過嘅操作（新增／更新／刪除／複製活動、更改報名狀態、寄出活動前提醒），最新嘅排最前，最多顯示 100 項。</p>
      <p v-if="loading" class="meta">載入緊…</p>
      <p v-if="error" class="alert err">{{ error }}</p>
      <div v-if="!loading && !error" style="overflow-x:auto">
        <table style="border-collapse:collapse;width:100%;font-size:.92rem">
          <thead>
            <tr>
              <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">編號</th>
              <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">時間</th>
              <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">操作</th>
              <th style="border:1px solid var(--border);padding:.45rem .6rem;text-align:left;background:var(--bg)">詳情</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in rows" :key="r.id">
              <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ i + 1 }}</td>
              <td style="border:1px solid var(--border);padding:.45rem .6rem;white-space:nowrap">{{ fmtTime(r.created_at) }}</td>
              <td style="border:1px solid var(--border);padding:.45rem .6rem;white-space:nowrap">{{ labels[r.action] || r.action }}</td>
              <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.detail || '—' }}</td>
            </tr>
            <tr v-if="!rows.length">
              <td colspan="4" style="border:1px solid var(--border);padding:.45rem .6rem;color:var(--muted)">暫時未有操作記錄</td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  </main>
</template>
