<script setup lang="ts">
definePageMeta({ middleware: 'admin' })

const { data: events } = await useFetch<any[]>('/api/events')
const selectedId = ref('')
const msg = ref('')
const uploading = ref(false)

const selected = computed(() => events.value?.find((e: any) => e.id === selectedId.value))

async function uploadPoster(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || !selectedId.value) return
  msg.value = ''
  uploading.value = true
  try {
    const fd = new FormData()
    fd.append('file', file)
    await $fetch(`/api/admin/events/${selectedId.value}/poster`, { method: 'POST', body: fd })
    msg.value = '✅ 海報已上載，首頁同活動頁即刻會顯示（可能要等快取過期最多 60 秒）'
    await refreshNuxtData()
  } catch (err: any) {
    msg.value = `❌ ${err?.data?.statusMessage || '上載失敗'}`
  } finally {
    uploading.value = false
    input.value = ''
  }
}
</script>

<template>
  <main class="container">
    <NuxtLink to="/admin" class="back-link">← 返回管理後台</NuxtLink>
    <section class="panel">
      <h1>活動海報</h1>
      <p class="meta">揀活動，再上載海報圖（PNG／JPEG／WebP／GIF，最大 5MB）。</p>

      <label class="field">
        活動
        <select v-model="selectedId" style="display:block;width:100%;margin-top:.4rem;padding:.7rem .9rem;font-size:1rem;border:1px solid var(--border);border-radius:10px;background:#fff">
          <option value="" disabled>請選擇活動</option>
          <option v-for="e in events" :key="e.id" :value="e.id">{{ e.title }}</option>
        </select>
      </label>

      <div v-if="selected">
        <img v-if="selected.poster_key" :src="`/api/events/${selected.id}/poster`" :alt="selected.title" class="poster-banner" />
        <p v-else class="meta">呢個活動暫時未有海報。</p>
        <label class="field">
          {{ selected.poster_key ? '更換海報' : '上載海報' }}
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" :disabled="uploading" @change="uploadPoster" />
        </label>
      </div>
      <p v-if="msg" class="alert" :class="msg.startsWith('✅') ? 'ok' : 'err'">{{ msg }}</p>
    </section>
  </main>
</template>
