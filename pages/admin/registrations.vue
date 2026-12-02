<script setup lang="ts">
definePageMeta({ middleware: 'admin' })

const { data: events } = await useFetch<any[]>('/api/admin/events')
const selectedId = ref('')
const rows = ref<any[]>([])
const error = ref('')
const loading = ref(false)

const statusLabel: Record<string, string> = {
  confirmed: '已確認', waitlisted: '候補', cancelled: '已取消', checked_in: '已簽到'
}

async function load() {
  if (!selectedId.value) return
  error.value = ''
  loading.value = true
  try {
    rows.value = await $fetch<any[]>('/api/admin/registrations', { query: { eventId: selectedId.value } })
  } catch (e: any) {
    error.value = e?.data?.statusMessage || '載入失敗'
    rows.value = []
  } finally {
    loading.value = false
  }
}

watch(selectedId, load)

const csvUrl = computed(() => selectedId.value
  ? `/api/admin/registrations?eventId=${encodeURIComponent(selectedId.value)}&format=csv`
  : '')
</script>

<template>
  <main class="container">
    <NuxtLink to="/admin" class="back-link">← 返回管理後台</NuxtLink>
    <section class="panel" style="max-width:760px">
      <h1>報名名單</h1>
      <label class="field">
        活動
        <select v-model="selectedId" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
          <option value="" disabled>請選擇活動</option>
          <option v-for="e in events" :key="e.id" :value="e.id">{{ e.title }}</option>
        </select>
      </label>

      <p v-if="loading" class="meta">載入緊…</p>
      <p v-if="error" class="alert err">{{ error }}</p>

      <template v-if="selectedId && !loading && !error">
        <p class="meta">共 {{ rows.length }} 個報名 · <a :href="csvUrl">下載 CSV</a></p>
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
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.id">
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.staff_name || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.email }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.group_name || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.unit_code || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.grade || '—' }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ statusLabel[r.status] || r.status }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.created_at }}</td>
                <td style="border:1px solid var(--border);padding:.45rem .6rem">{{ r.checked_in_at || '—' }}</td>
              </tr>
              <tr v-if="!rows.length">
                <td colspan="9" style="border:1px solid var(--border);padding:.45rem .6rem;color:var(--muted)">暫時未有人報名</td>
              </tr>
            </tbody>
          </table>
        </div>
      </template>
    </section>
  </main>
</template>
